import type { QueryClient } from "./index";
import type { SalesReportSummary } from "../sales-report-types";

export type SalesReportRow = {
  runId: string;
  starterUserId: string;
  approverUserId: string | null;
  status: string;
  currentStep: string;
  error: string | null;
  reportJson: SalesReportSummary | null;
  periodStart: string;
  periodEnd: string;
  createdAt: Date | string;
  updatedAt: Date | string;
};

export async function createSalesReportRequest(
  client: QueryClient,
  input: { orgId: string; runId: string; starterUserId: string; periodStart: string; periodEnd: string },
): Promise<void> {
  await client.query(
    `INSERT INTO reports (org_id, run_id, starter_user_id, status, current_step, period_start, period_end)
     VALUES ($1, $2, $3, 'queued', 'Queued', $4, $5)`,
    [input.orgId, input.runId, input.starterUserId, input.periodStart, input.periodEnd],
  );
}

export async function getSalesReport(
  client: QueryClient,
  orgId: string,
  runId: string,
): Promise<SalesReportRow | undefined> {
  const query = await client.query<SalesReportRow>(
    `SELECT run_id AS "runId", starter_user_id AS "starterUserId", approver_user_id AS "approverUserId",
            status, current_step AS "currentStep", error, report_json AS "reportJson",
            period_start AS "periodStart", period_end AS "periodEnd",
            created_at AS "createdAt", updated_at AS "updatedAt"
     FROM reports WHERE org_id = $1 AND run_id = $2 LIMIT 1`,
    [orgId, runId],
  );
  return query.rows[0];
}

export async function findLatestAwaitingSalesReport(
  client: QueryClient,
  orgId: string,
  starterUserId: string,
): Promise<SalesReportRow | undefined> {
  const query = await client.query<SalesReportRow>(
    `SELECT run_id AS "runId", starter_user_id AS "starterUserId", approver_user_id AS "approverUserId",
            status, current_step AS "currentStep", error, report_json AS "reportJson",
            period_start AS "periodStart", period_end AS "periodEnd",
            created_at AS "createdAt", updated_at AS "updatedAt"
     FROM reports
     WHERE org_id = $1 AND starter_user_id = $2 AND status = 'awaiting_confirmation'
     ORDER BY created_at DESC LIMIT 1`,
    [orgId, starterUserId],
  );
  return query.rows[0];
}

export async function findPendingSalesReportsForStarter(
  client: QueryClient,
  orgId: string,
  starterUserId: string,
): Promise<Array<{ runId: string }>> {
  const query = await client.query<{ runId: string }>(
    `SELECT run_id AS "runId"
     FROM reports
     WHERE org_id = $1 AND starter_user_id = $2
       AND status IN ('queued', 'running', 'awaiting_confirmation', 'awaiting_approval', 'approval_sent')
     ORDER BY created_at`,
    [orgId, starterUserId],
  );
  return query.rows;
}

export async function updateSalesReportState(
  client: QueryClient,
  input: { orgId: string; runId: string; starterUserId: string; status: string; currentStep: string; error?: string | null },
): Promise<boolean> {
  const updated = await client.query(
    `UPDATE reports
     SET status = $4, current_step = $5, error = $6, updated_at = now()
     WHERE org_id = $1 AND run_id = $2 AND starter_user_id = $3
     RETURNING run_id`,
    [input.orgId, input.runId, input.starterUserId, input.status, input.currentStep, input.error ?? null],
  );
  return updated.rowCount === 1;
}

export async function saveSalesReportForApproval(
  client: QueryClient,
  input: { orgId: string; runId: string; starterUserId: string; summary: SalesReportSummary },
): Promise<boolean> {
  const updated = await client.query(
    `UPDATE reports
     SET status = 'awaiting_approval', current_step = 'Waiting for admin approval',
         report_json = $4::jsonb, error = NULL, updated_at = now()
     WHERE org_id = $1 AND run_id = $2 AND starter_user_id = $3
     RETURNING run_id`,
    [input.orgId, input.runId, input.starterUserId, JSON.stringify(input.summary)],
  );
  return updated.rowCount === 1;
}

export async function recordSalesReportApproval(
  client: QueryClient,
  input: { orgId: string; runId: string; approverUserId: string },
): Promise<boolean> {
  const updated = await client.query(
    `UPDATE reports
     SET status = 'approval_sent', current_step = 'Approval received', approver_user_id = $3,
         error = NULL, updated_at = now()
     WHERE org_id = $1 AND run_id = $2 AND status = 'awaiting_approval' AND approver_user_id IS NULL
     RETURNING run_id`,
    [input.orgId, input.runId, input.approverUserId],
  );
  return updated.rowCount === 1;
}

export async function undoSalesReportApproval(
  client: QueryClient,
  input: { orgId: string; runId: string; approverUserId: string },
): Promise<void> {
  await client.query(
    `UPDATE reports
     SET status = 'awaiting_approval', current_step = 'Waiting for admin approval',
         approver_user_id = NULL, updated_at = now()
     WHERE org_id = $1 AND run_id = $2 AND status = 'approval_sent' AND approver_user_id = $3`,
    [input.orgId, input.runId, input.approverUserId],
  );
}

export async function publishSalesReport(
  client: QueryClient,
  input: {
    orgId: string;
    runId: string;
    starterUserId: string;
    approverUserId: string;
    periodStart: string;
    periodEnd: string;
    summary: SalesReportSummary;
  },
): Promise<void> {
  const published = await client.query(
    `INSERT INTO reports (org_id, run_id, starter_user_id, approver_user_id, status, current_step,
                          report_json, period_start, period_end, published_at, updated_at)
     VALUES ($1, $2, $3, $4, 'published', 'Published', $7::jsonb, $5, $6, now(), now())
     ON CONFLICT (run_id) DO UPDATE SET
       approver_user_id = EXCLUDED.approver_user_id,
       status = 'published', current_step = 'Published', report_json = EXCLUDED.report_json,
       error = NULL, published_at = COALESCE(reports.published_at, now()), updated_at = now()
     WHERE reports.org_id = EXCLUDED.org_id AND reports.starter_user_id = EXCLUDED.starter_user_id
       AND reports.status <> 'refused'`,
    [input.orgId, input.runId, input.starterUserId, input.approverUserId,
      input.periodStart, input.periodEnd, JSON.stringify(input.summary)],
  );
  if (published.rowCount !== 1) throw new Error("The report run ID is already owned by another report.");
}

export type ReportOrderCursor = Readonly<{ placedAt: string; orderId: string }>;
export const SALES_REPORT_PAGE_SIZE = 100;

export async function readSalesReportPage(
  client: QueryClient,
  input: { orgId: string; periodStart: string; periodEnd: string; cursor: ReportOrderCursor | null },
) {
  const orders = await client.query<{
    id: string; placedAt: Date | string; customerId: string; customerName: string;
  }>(
    `SELECT o.id::text AS id, o.placed_at AS "placedAt", o.customer_id::text AS "customerId",
            c.name AS "customerName"
     FROM orders o
     JOIN customers c ON c.org_id = o.org_id AND c.id = o.customer_id
     WHERE o.org_id = $1 AND o.placed_at >= $2 AND o.placed_at < $3
       AND ($4::timestamptz IS NULL OR (o.placed_at, o.id) > ($4::timestamptz, $5::uuid))
     ORDER BY o.placed_at, o.id
     LIMIT $6`,
    [input.orgId, input.periodStart, input.periodEnd, input.cursor?.placedAt ?? null,
      input.cursor?.orderId ?? null, SALES_REPORT_PAGE_SIZE + 1],
  );

  const hasMore = orders.rows.length > SALES_REPORT_PAGE_SIZE;
  const pageOrders = orders.rows.slice(0, SALES_REPORT_PAGE_SIZE).map((order) => ({
    id: order.id,
    placedAt: order.placedAt instanceof Date ? order.placedAt.toISOString() : new Date(order.placedAt).toISOString(),
    customerId: order.customerId,
    customerName: order.customerName,
  }));
  const orderIds = pageOrders.map((order) => order.id);
  const items = orderIds.length === 0 ? { rows: [] } : await client.query<{
    orderId: string; productId: string; sku: string; productName: string; quantity: number; unitPrice: string;
  }>(
    `SELECT item.order_id::text AS "orderId", product.id::text AS "productId", product.sku,
            product.name AS "productName", item.quantity, item.unit_price::text AS "unitPrice"
     FROM order_items item
     JOIN products product ON product.org_id = item.org_id AND product.id = item.product_id
     WHERE item.org_id = $1 AND item.order_id = ANY($2::uuid[])
     ORDER BY item.order_id, item.line_number`,
    [input.orgId, orderIds],
  );
  const last = pageOrders.at(-1);
  return {
    orders: pageOrders,
    items: items.rows,
    nextCursor: hasMore && last ? { placedAt: last.placedAt, orderId: last.id } : null,
  };
}
