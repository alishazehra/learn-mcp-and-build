import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { hasTaskClientCapabilityV2 } from "@modelcontextprotocol/ext-tasks/core/v2";
import { claimSalesReportResponse, createSalesReportTask, finishSalesReportTaskResponse, salesReportTaskStorageKey } from "../src/user-state-core.ts";
import { getSalesReport } from "../src/db/sales-reports.ts";
import {
  addSalesReportPage,
  emptySalesReportAccumulator,
  formatSalesReportSummaryText,
  reportApprovalEventSchema,
  salesReportParamsSchema,
  salesReportSummary,
} from "../src/sales-report-types.ts";

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("sales report workflow accepts bounded request IDs from event recovery envelopes", () => {
  const parsed = salesReportParamsSchema.safeParse({
    tenant: {
      orgId: "org-a",
      userId: "user-a",
      requestId: "recovery-6545ec41-0568-4289-8bfd-ff836e10b2e1",
    },
    runId: "6545ec41-0568-4289-8bfd-ff836e10b2e1",
    periodStart: "2025-12-07T00:00:00.000Z",
    periodEnd: "2026-12-07T00:00:00.000Z",
  });
  assert.equal(parsed.success, true);
});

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
  const authorization = source("../src/report-authorization.ts");
  assert.match(workflow, /step\.waitForEvent<ReportApprovalEvent>/);
  assert.match(workflow, /resolveTenant\(\{ sub: params\.tenant\.userId, reference_id: params\.tenant\.orgId \}/);
  assert.match(workflow, /areReportActorsCurrentlyAuthorized\(env\.AUTH_DB, params\.tenant\.orgId, params\.tenant\.userId, approverUserId\)/);
  assert.match(authorization, /resolveTenant\(\{ sub: approverUserId, reference_id: orgId \}/);
  assert.match(authorization, /approver\.role === "admin"/);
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

test("tasks/get hides another company's report and tasks/cancel cannot bypass typed confirmation", async () => {
  const taskHandler = source("../src/sales-report-tasks.ts");
  const taskId = "71cd71ce-0000-4000-8000-000000000001";
  const missingTaskId = "71cd71ce-0000-4000-8000-000000000099";
  const reportRows = new Map([[`company-a:${taskId}`, { runId: taskId, status: "running" }]]);
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      assert.match(sql, /FROM reports WHERE org_id = \$1 AND run_id = \$2 LIMIT 1/);
      const row = reportRows.get(`${values[0]}:${values[1]}`);
      return { rows: row ? [row] : [] };
    },
  };

  const owned = await getSalesReport(client, "company-a", taskId);
  const foreignGet = await getSalesReport(client, "company-b", taskId);
  const nonexistent = await getSalesReport(client, "company-b", missingTaskId);
  assert.deepEqual(owned, { runId: taskId, status: "running" });
  assert.equal(foreignGet, undefined);
  assert.equal(nonexistent, undefined);
  assert.deepEqual(calls[1].values, ["company-b", taskId]);

  assert.match(taskHandler, /const snapshot = await taskSnapshot\(env, tenant, parsed\.data\.params\.taskId\)/);
  assert.match(taskHandler, /async function getReport\(env: Env, tenant: TenantContext, taskId: string\)[\s\S]*getSalesReport\(client, tenant\.orgId, taskId\)/);
  assert.match(taskHandler, /export async function cancelSalesReport[\s\S]*const report = await getReport\(env, tenant, taskId\)/);
  assert.match(taskHandler, /Task cancellation requires typed confirmation/);
  assert.doesNotMatch(taskHandler, /cancelSalesReport\(env, tenant, parsed\.data\.params\.taskId\)/);
  assert.match(taskHandler, /error: \{ code: -32602, message: TASK_NOT_FOUND \}/);
  assert.match(taskHandler, /const TASK_NOT_FOUND = "Task was not found\."/);
});

test("sales report tools include scoped cancellation; MCP clients receive a task handle", async () => {
  const tools = source("../src/sales-report-tools.ts");
  for (const name of ["start_sales_report", "get_report_status", "approve_report", "cancel_sales_report"]) {
    assert.match(tools, new RegExp(`registerTool\\("${name}"`));
  }
  assert.match(tools, /getSalesReport\(client, tenant\.orgId, runId\)/);
  assert.match(tools, /destructiveHint: true/);
  assert.match(tools, /taskSupport: "optional" as const/);
  assert.match(tools, /hasTaskClientCapabilityV2/);
  assert.match(tools, /confirm_sales_report_task/);
  assert.match(tools, /taskId: runId/);
  assert.match(tools, /resourceUri: widgetUris\.salesReport/);
  assert.match(source("../src/tenant-inputs.ts"), /get_report_status: z\.object\(\{ runId: z\.string\(\)\.uuid\(\) \}\)\.strict\(\)/);
  const userState = source("../src/user-state.ts");
  assert.match(userState, /beginSalesReportResponse/);
  assert.match(source("../src/user-state-core.ts"), /SALES_REPORT_TASK_RETENTION_MS = 30 \* 60 \* 1000/);
  assert.match(tools, /taskId: z\.string\(\)\.uuid\(\)\.optional\(\)/);
  assert.match(tools, /task_id: z\.string\(\)\.uuid\(\)/);
  const taskHandler = source("../src/sales-report-tasks.ts");
  assert.match(taskHandler, /latestSalesReportTask\(\)/);
  assert.match(taskHandler, /findLatestAwaitingSalesReport/);
  assert.match(taskHandler, /matchingFinal/);
  assert.match(taskHandler, /\["queued", "running", "awaiting_confirmation"\]/);
  assert.match(taskHandler, /LOOKUP taskId=/);
  assert.match(tools, /SAVED taskId=/);
  assert.match(taskHandler, /if \(!report \|\| report\.starterUserId !== tenant\.userId\) return taskNotFound\(id\)/);
  assert.match(taskHandler, /const snapshot = await taskSnapshot\(env, tenant, parsed\.data\.params\.taskId\)/);
  assert.match(taskHandler, /const report = await getReport\(env, tenant, parsed\.data\.params\.taskId\)/);
  assert.match(taskHandler, /export async function cancelSalesReport/);
  assert.match(taskHandler, /await workflow\.terminate\(\)/);
  assert.match(taskHandler, /cancelled because its starter is no longer a company member/);
  assert.match(taskHandler, /resolveTenant\(\{ sub: report\.starterUserId, reference_id: tenant\.orgId \}/);
  assert.match(source("../src/sales-report-workflow.ts"), /const CONFIRMATION_EVENT = "report_confirmation"/);
  assert.equal(salesReportTaskStorageKey("org-a", "user-a", "task-a"), "org:org-a:user:user-a:sales_report_task:task-a");
  const saved = createSalesReportTask("task-a", 1_000);
  assert.equal(saved.expiresAt - saved.createdAt, 30 * 60 * 1000);
  const firstConfirm = claimSalesReportResponse(saved, true, 2_000);
  assert.equal(firstConfirm?.shouldApply, true);
  const confirmed = finishSalesReportTaskResponse(firstConfirm.record, true);
  const repeatedConfirm = claimSalesReportResponse(confirmed, true, 3_000);
  assert.equal(repeatedConfirm?.shouldApply, false);
  assert.equal(repeatedConfirm?.record.confirmation, "confirmed");

  const server = new McpServer({ name: "task-handle-simulation", version: "1.0.0" });
  const taskId = "71cd71ce-0000-4000-8000-000000000001";
  const simulatedTaskTool = server.registerTool("generate_sales_report", {
    inputSchema: z.object({ periodMonths: z.literal(18) }),
    _meta: { ui: { resourceUri: "ui://stockroom/task-status.html" } },
  }, async (_args, context) => {
    if (hasTaskClientCapabilityV2({ _meta: context.mcpReq._meta })) return {
      content: [{ type: "text", text: `Task ID: ${taskId}` }],
      structuredContent: { resultType: "task", taskId, status: "input_required", task: { taskId, status: "awaiting_confirmation" } },
      resultType: "task", taskId, status: "input_required",
      _meta: { ui: { resourceUri: "ui://stockroom/task-status.html" } },
    };
    return {
      content: [{ type: "text", text: `Confirm this report with confirm_sales_report_task. Task ID: ${taskId}` }],
      structuredContent: { taskId, status: "awaiting_confirmation", confirmWith: "confirm_sales_report_task" },
      _meta: { ui: { resourceUri: "ui://stockroom/task-status.html" } },
    };
  });
  Object.assign(simulatedTaskTool, { execution: { taskSupport: "optional" } });
  const client = new Client({ name: "task-handle-simulation-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    const listed = await client.listTools();
    const declared = listed.tools.find(({ name }) => name === "generate_sales_report");
    assert.equal(declared.execution?.taskSupport, "optional");
    assert.equal(declared._meta?.ui?.resourceUri, "ui://stockroom/task-status.html");
    const fallback = await client.callTool({ name: "generate_sales_report", arguments: { periodMonths: 18 } });
    assert.equal(fallback.structuredContent.confirmWith, "confirm_sales_report_task");
    assert.equal(fallback.structuredContent.taskId, taskId);
    const taskCall = await simulatedTaskTool.handler({ periodMonths: 18 }, {
      mcpReq: { _meta: { "io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/tasks": {} } } } },
    });
    assert.equal(taskCall.taskId, taskId);
    assert.equal(taskCall.structuredContent.taskId, taskId);
  } finally {
    await Promise.all([client.close(), server.close()]);
  }
});
