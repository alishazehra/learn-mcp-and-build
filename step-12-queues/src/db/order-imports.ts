import type { QueryClient } from "./index";
import type { TenantEnvelope } from "../tenant";

const FAILURE_DETAILS_LIMIT = 10;

export async function getOrderImportStatusForTenant(
  client: QueryClient,
  orgId: string,
  userId: string,
  importId: string,
) {
  const found = await client.query<{
    status: string;
    total_rows: number;
    queued_batches: number;
    total_batches: number;
    refused_reason: string | null;
  }>(
    `SELECT status, total_rows, queued_batches, total_batches, refused_reason
     FROM imports WHERE org_id = $1 AND user_id = $2 AND id = $3 LIMIT 1`,
    [orgId, userId, importId],
  );
  const imported = found.rows[0];
  if (!imported) return undefined;

  const counts = await client.query<{ done: number; failed: number; pending: number }>(
    `SELECT count(*) FILTER (WHERE status = 'completed')::int AS done,
            count(*) FILTER (WHERE status IN ('failed', 'refused'))::int AS failed,
            count(*) FILTER (WHERE status = 'pending')::int AS pending
     FROM import_rows WHERE org_id = $1 AND import_id = $2`,
    [orgId, importId],
  );
  const failedRows = await client.query<{ row_number: number; reason: string | null; status: string }>(
    `SELECT row_number, reason, status FROM import_rows
     WHERE org_id = $1 AND import_id = $2 AND status IN ('failed', 'refused')
     ORDER BY row_number LIMIT $3`,
    [orgId, importId, FAILURE_DETAILS_LIMIT],
  );
  const summary = counts.rows[0] ?? { done: 0, failed: 0, pending: 0 };
  const isFinished = ["completed", "completed_with_errors", "refused"].includes(imported.status);
  return {
    importId,
    status: imported.status,
    is_finished: isFinished,
    rowsDone: Number(summary.done),
    rowsFailed: Number(summary.failed),
    rowsPending: Number(summary.pending),
    totalRows: imported.total_rows,
    batches: { queued: imported.queued_batches, total: imported.total_batches },
    refusalReason: imported.refused_reason,
    failedRowDetails: failedRows.rows.map((row) => ({ rowNumber: row.row_number, status: row.status, reason: row.reason })),
    failureDetailsLimit: FAILURE_DETAILS_LIMIT,
    failureDetailsTruncated: Number(summary.failed) > failedRows.rows.length,
  };
}

export async function createOrderImportForTenant(
  client: QueryClient,
  tenant: TenantEnvelope,
  importId: string,
  totalRows: number,
  totalBatches: number,
): Promise<void> {
  const inserted = await client.query(
    `INSERT INTO imports (org_id, id, user_id, request_id, status, total_rows, total_batches)
     VALUES ($1, $2, $3, $4, 'queueing', $5, $6)
     RETURNING id`,
    [tenant.orgId, importId, tenant.userId, tenant.requestId, totalRows, totalBatches],
  );
  if (inserted.rowCount !== 1) throw new Error("Import record could not be created.");
}

export async function updateOrderImportQueueStatusForTenant(
  client: QueryClient,
  orgId: string,
  importId: string,
  status: "queued" | "queue_failed",
  queuedBatches: number,
): Promise<void> {
  const updated = await client.query(
    `UPDATE imports
     SET queued_batches = $3,
         status = CASE WHEN status = 'queueing' THEN $4 ELSE status END,
         updated_at = now()
     WHERE org_id = $1 AND id = $2`,
    [orgId, importId, queuedBatches, status],
  );
  if (updated.rowCount !== 1) throw new Error("Import queue status could not be updated.");
}
