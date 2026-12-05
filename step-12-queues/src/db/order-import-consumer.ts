import type { QueryClient } from "./index";
import type { OrderImportRow } from "../order-imports";
import type { TenantContext } from "../tenant";
import { CreateOrderValidationError, createOrderForTenant } from "./create-order";

export type ImportRowOutcome = "completed" | "failed" | "refused";

export async function processImportRow(
  client: QueryClient,
  tenant: TenantContext,
  importId: string,
  row: OrderImportRow,
): Promise<void> {
  const imported = await client.query<{ user_id: string; status: string; refused_reason: string | null }>(
    "SELECT user_id, status, refused_reason FROM imports WHERE org_id = $1 AND id = $2 FOR UPDATE",
    [tenant.orgId, importId],
  );
  const record = imported.rows[0];
  if (!record) throw new PermanentImportError("Import was not found in this company.");
  if (record.user_id !== tenant.userId) throw new PermanentImportError("Import owner does not match the message user.");
  if (["completed", "completed_with_errors"].includes(record.status)) return;

  await client.query(
    `INSERT INTO import_rows (org_id, import_id, row_number, status)
     VALUES ($1, $2, $3, 'pending') ON CONFLICT DO NOTHING`,
    [tenant.orgId, importId, row.rowNumber],
  );
  const existing = await client.query<{ status: string }>(
    "SELECT status FROM import_rows WHERE org_id = $1 AND import_id = $2 AND row_number = $3 FOR UPDATE",
    [tenant.orgId, importId, row.rowNumber],
  );
  if (existing.rows[0]?.status !== "pending") return;
  if (record.status === "refused") {
    await finishRow(client, tenant.orgId, importId, row.rowNumber, "refused", null,
      record.refused_reason ?? "Import was refused.");
    return;
  }

  const customerId = row.customerId.trim();
  const productId = row.productId.trim();
  const quantity = Number(row.quantity.trim());
  if (!isUuid(customerId) || !isUuid(productId) || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100_000) {
    await finishRow(client, tenant.orgId, importId, row.rowNumber, "failed", null, "Customer ID, product ID, or quantity is invalid.");
    return;
  }

  try {
    const created = await createOrderForTenant(client, tenant.orgId, {
      customerId,
      items: [{ productId, quantity }],
    });
    await finishRow(client, tenant.orgId, importId, row.rowNumber, "completed", created.order.id, null);
  } catch (error) {
    if (!(error instanceof CreateOrderValidationError)) throw error;
    await finishRow(client, tenant.orgId, importId, row.rowNumber, "failed", null, error.message);
  }
}

export async function markImportRows(
  client: QueryClient,
  tenant: TenantContext,
  importId: string,
  rows: OrderImportRow[],
  outcome: ImportRowOutcome,
  reason: string,
): Promise<void> {
  const imported = await client.query<{ user_id: string; status: string }>(
    "SELECT user_id, status FROM imports WHERE org_id = $1 AND id = $2 FOR UPDATE",
    [tenant.orgId, importId],
  );
  const record = imported.rows[0];
  if (!record) throw new PermanentImportError("Import was not found in this company.");
  if (record.user_id !== tenant.userId) throw new PermanentImportError("Import owner does not match the message user.");

  for (const row of rows) {
    await client.query(
      `INSERT INTO import_rows (org_id, import_id, row_number, status, reason)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT DO NOTHING`,
      [tenant.orgId, importId, row.rowNumber, outcome, reason],
    );
    await client.query(
      `UPDATE import_rows SET status = $4, reason = $5, updated_at = now()
       WHERE org_id = $1 AND import_id = $2 AND row_number = $3 AND status = 'pending'`,
      [tenant.orgId, importId, row.rowNumber, outcome, reason],
    );
  }
  if (outcome === "refused") {
    await client.query(
      `UPDATE imports SET status = 'refused', refused_reason = $3, updated_at = now()
       WHERE org_id = $1 AND id = $2 AND status NOT IN ('completed', 'completed_with_errors')`,
      [tenant.orgId, importId, reason],
    );
  } else {
    await client.query(
      `UPDATE imports SET status = 'processing', updated_at = now()
       WHERE org_id = $1 AND id = $2 AND status IN ('queueing', 'queued', 'queue_failed')`,
      [tenant.orgId, importId],
    );
  }
}

export async function finalizeImport(client: QueryClient, orgId: string, importId: string): Promise<void> {
  await client.query(
    `UPDATE imports i SET status = CASE
       WHEN i.status = 'refused' THEN 'refused'
       WHEN counts.finished >= i.total_rows AND counts.failed = 0 THEN 'completed'
       WHEN counts.finished >= i.total_rows THEN 'completed_with_errors'
       ELSE 'processing' END,
       updated_at = now()
     FROM (SELECT count(*) FILTER (WHERE status IN ('completed','failed','refused')) AS finished,
                  count(*) FILTER (WHERE status IN ('failed','refused')) AS failed
           FROM import_rows WHERE org_id = $1 AND import_id = $2) counts
     WHERE i.org_id = $1 AND i.id = $2 AND i.status <> 'refused'`,
    [orgId, importId],
  );
}

async function finishRow(
  client: QueryClient,
  orgId: string,
  importId: string,
  rowNumber: number,
  status: "completed" | "failed" | "refused",
  orderId: string | null,
  reason: string | null,
): Promise<void> {
  await client.query(
    `UPDATE import_rows SET status = $4, order_id = $5, reason = $6, updated_at = now()
     WHERE org_id = $1 AND import_id = $2 AND row_number = $3 AND status = 'pending'`,
    [orgId, importId, rowNumber, status, orderId, reason],
  );
}

export class PermanentImportError extends Error {}

export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

