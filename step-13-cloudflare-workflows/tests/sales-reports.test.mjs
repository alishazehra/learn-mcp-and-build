import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  addSalesReportPage,
  emptySalesReportAccumulator,
  formatSalesReportSummaryText,
  reportApprovalEventSchema,
  salesReportSummary,
} from "../src/sales-report-types.ts";

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("sales report accumulator totals orders, months, products, and customers", () => {
  const page = {
    orders: [
      { id: "order-a", placedAt: "2026-10-02T10:00:00.000Z", customerId: "customer-a", customerName: "Acme" },
      { id: "order-b", placedAt: "2026-11-03T11:00:00.000Z", customerId: "customer-a", customerName: "Acme" },
    ],
    items: [
      { orderId: "order-a", productId: "product-a", sku: "A-1", productName: "Widget", quantity: 2, unitPrice: "12.50" },
      { orderId: "order-a", productId: "product-b", sku: "B-1", productName: "Cable", quantity: 1, unitPrice: "4.00" },
      { orderId: "order-b", productId: "product-a", sku: "A-1", productName: "Widget", quantity: 3, unitPrice: "12.50" },
    ],
    nextCursor: null,
  };
  const summary = salesReportSummary(
    addSalesReportPage(emptySalesReportAccumulator(), page),
    "2025-12-05T00:00:00.000Z",
    "2026-12-05T00:00:00.000Z",
  );

  assert.deepEqual(summary.totals, { orders: 2, units: 6, revenueCents: 6650 });
  assert.deepEqual(summary.byMonth.map(({ month, orders, units, revenueCents }) => ({ month, orders, units, revenueCents })), [
    { month: "2026-10", orders: 1, units: 3, revenueCents: 2900 },
    { month: "2026-11", orders: 1, units: 3, revenueCents: 3750 },
  ]);
  assert.equal(summary.byProduct[0].productId, "product-a");
  assert.equal(summary.byProduct[0].units, 5);
  assert.equal(summary.byCustomer[0].orders, 2);
  assert.equal(summary.byCustomer[0].revenueCents, 6650);
});

test("published report text includes monthly, product, and customer totals", () => {
  const summary = {
    periodStart: "2026-01-01T00:00:00.000Z",
    periodEnd: "2026-12-01T00:00:00.000Z",
    totals: { orders: 2, units: 5, revenueCents: 6650 },
    byMonth: [{ month: "2026-10", orders: 1, units: 2, revenueCents: 2900 }],
    byProduct: [{ productId: "p1", sku: "SKU-1", name: "Widget", units: 5, revenueCents: 6650 }],
    byCustomer: [{ customerId: "c1", name: "Acme", orders: 2, units: 5, revenueCents: 6650 }],
  };
  const text = formatSalesReportSummaryText(summary);
  assert.match(text, /Totals: 2 orders, 5 units, \$66\.50 revenue/);
  assert.match(text, /2026-10: 1 orders, 2 units, \$29\.00 revenue/);
  assert.match(text, /Widget \(SKU-1\): 5 units, \$66\.50 revenue/);
  assert.match(text, /Acme: 2 orders, 5 units, \$66\.50 revenue/);
  assert.match(formatSalesReportSummaryText({ ...summary, byMonth: [], byProduct: [], byCustomer: [] }), /No orders in this period/);
});

test("approval event schema binds the event to a report and company", () => {
  const valid = { orgId: "org-a", runId: "dbd8bdde-a555-4f86-9489-894a85aa3501", approverUserId: "admin-a" };
  assert.equal(reportApprovalEventSchema.safeParse(valid).success, true);
  assert.equal(reportApprovalEventSchema.safeParse({ ...valid, runId: "other-run", orgId: "org-b" }).success, false);
});

test("workflow rechecks both memberships before publishing and waits for a typed approval", () => {
  const workflow = source("../src/sales-report-workflow.ts");
  assert.match(workflow, /step\.waitForEvent<ReportApprovalEvent>/);
  assert.match(workflow, /resolveTenant\(\{ sub: params\.tenant\.userId, reference_id: params\.tenant\.orgId \}/);
  assert.match(workflow, /resolveTenant\(\{ sub: approverUserId, reference_id: params\.tenant\.orgId \}/);
  assert.match(workflow, /approver\.role !== "admin"/);
  assert.match(workflow, /status: "refused"/);
});

test("reports use run-ID upserts and forced tenant row-level security", () => {
  const database = source("../src/db/sales-reports.ts");
  const migration = source("../db/migrations/0008_sales_reports.sql");
  assert.match(database, /ON CONFLICT \(run_id\) DO UPDATE/);
  assert.match(database, /WHERE org_id = \$1 AND run_id = \$2/);
  assert.match(database, /WHERE o\.org_id = \$1/);
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /USING \(org_id = current_setting\('app\.tenant_id', true\)\)/);
  assert.match(migration, /WITH CHECK \(org_id = current_setting\('app\.tenant_id', true\)\)/);
});

test("three report tools are registered with scoped IDs and explicit annotations", () => {
  const tools = source("../src/sales-report-tools.ts");
  for (const name of ["start_sales_report", "get_report_status", "approve_report"]) {
    assert.match(tools, new RegExp(`registerTool\\("${name}"`));
  }
  assert.match(tools, /getSalesReport\(client, tenant\.orgId, runId\)/);
  assert.match(tools, /destructiveHint: true/);
  assert.match(source("../src/tenant-inputs.ts"), /get_report_status: z\.object\(\{ runId: z\.string\(\)\.uuid\(\) \}\)\.strict\(\)/);
});
