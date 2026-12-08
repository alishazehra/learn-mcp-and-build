import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { averageOrderTotal, changeFraction, previousRange } from "../src/db/sales-overview.ts";
import { toolInputSchemas } from "../src/tenant-inputs.ts";

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const worker = source("../src/index.ts");
const skills = source("../src/skills.ts");
const overviewInput = toolInputSchemas.get_sales_overview;

test("the previous period has the same length and ends just before the chosen one", () => {
  const current = { from: "2026-01-01T00:00:00.000Z", to: "2026-01-31T23:59:59.999Z" };
  assert.deepEqual(previousRange(current), {
    from: "2025-12-01T00:00:00.000Z",
    to: "2025-12-31T23:59:59.999Z",
  });
});

test("change is a fraction, null without a previous value, and averages are rounded", () => {
  assert.equal(changeFraction(110, 100), 0.1);
  assert.equal(changeFraction(90, 100), -0.1);
  assert.equal(changeFraction(100, 0), null);
  assert.equal(changeFraction(0, 0), null);
  assert.equal(averageOrderTotal(100, 4), 25);
  assert.equal(averageOrderTotal(100, 0), 0);
});

test("the overview input accepts one period form and rejects tenant overrides", () => {
  assert.equal(overviewInput.safeParse({}).success, true);
  assert.equal(overviewInput.safeParse({ period: "last_quarter" }).success, true);
  assert.equal(overviewInput.safeParse({ period: "last_quarter", comparePrevious: false }).success, true);
  assert.equal(overviewInput.safeParse({ period: "last_quarter", month: "2026-07" }).success, false);
  assert.equal(overviewInput.safeParse({ period: "next_year" }).success, false);
  assert.equal(overviewInput.safeParse({ org_id: "org-other-company" }).success, false);
  assert.equal(overviewInput.safeParse({ user_id: "user-other" }).success, false);
});

test("get_sales_overview renders KPI cards from the resolved period", () => {
  assert.match(worker, /registerAppTool\(server, "get_sales_overview"/);
  assert.match(worker, /resourceUri: widgetUris\.kpiCard/);
  const start = worker.indexOf('registerAppTool(server, "get_sales_overview"');
  const block = worker.slice(start, worker.indexOf('registerAppTool(server, "list_customers"', start));
  assert.match(block, /const period = resolvePeriod\(input\) \?\? resolvePeriod\(\{ period: "this_month" \}\)!/);
  assert.match(block, /previousRange\(current\)/);
  assert.match(block, /totalsQuery\(tenant\.orgId, current, previous\)/);
  assert.match(block, /topProductQuery\(tenant\.orgId, current\)/);
  assert.match(block, /topCustomerQuery\(tenant\.orgId, current\)/);
  assert.match(block, /kpis: \[/);
  assert.match(block, /highlights/);
});

test("summary charts resolve a period and rank by revenue", () => {
  const start = worker.indexOf('registerAppTool(server, "get_sales_summary"');
  const block = worker.slice(start, worker.indexOf('server.registerTool("create_order"', start));
  assert.match(block, /const period = resolvePeriod\(input\)/);
  assert.match(block, /monthPointLabel/);
  assert.match(block, /points,/);
  assert.match(block, /secondaryLabel: "orders"/);
});

test("record lists render through the data table and stay tenant scoped", () => {
  const attached = worker.match(/resourceUri: widgetUris\.dataTable/g) ?? [];
  assert.ok(attached.length >= 7, `record lists should attach the data table ${attached.length} times`);
  for (const name of ["list_customers", "listCustomers", "list_products", "listProducts", "find_products", "view_draft", "get_order", "list_recent_events", "list_orders", "listOrders"]) {
    assert.match(worker, new RegExp(`registerAppTool\\(server, "${name}"`), `${name} must show a widget`);
  }
  for (const options of ["listCustomerOptions", "listProductOptions", "listOrderOptions"]) {
    const start = worker.indexOf(`const ${options} = {`);
    assert.match(worker.slice(start, worker.indexOf("};", start)), /resourceUri: widgetUris\.dataTable/);
  }
  assert.match(worker, /label: "Customer"/);
  assert.match(worker, /label: "Email"/);
  assert.match(worker, /label: "SKU"/);
  assert.match(worker, /label: "Match", format: "percent"/);
  assert.match(worker, /label: "Line total"/);
  assert.match(worker, /label: "Summary"/);
  assert.match(worker, /label: "Placed", format: "date"/);
  assert.match(worker, /name ILIKE \$2 ESCAPE/);
  assert.match(worker, /FROM products WHERE org_id = \$1[\s\S]*?name ILIKE \$2 ESCAPE/);
});

test("the draft view joins current catalog details without leaving the tenant", () => {
  const start = worker.indexOf('registerAppTool(server, "view_draft"');
  const block = worker.slice(start, worker.indexOf('server.registerTool("clear_draft"', start));
  assert.match(block, /getUserStateStub\(env, tenant\.orgId, tenant\.userId\)\.viewDraft\(\)/);
  assert.match(block, /inCompany\(tenant, env,/);
  assert.match(block, /FROM products WHERE org_id = \$1 AND id = ANY\(\$2::uuid\[\]\)/);
  assert.match(block, /missingProducts/);
  assert.match(block, /lineTotal/);
});

test("the recent activity table summarizes event payloads", () => {
  const start = worker.indexOf('registerAppTool(server, "list_recent_events"');
  const block = worker.slice(start, worker.indexOf('server.registerTool("show_event_report"', start));
  assert.match(block, /order\.created/);
  assert.match(block, /sales\.threshold_reached/);
  assert.match(block, /summary:/);
});

test("skills route intents with a dashboard skill and never forecast", () => {
  assert.match(skills, /name: sales-dashboard/);
  assert.match(skills, /get_sales_overview/);
  assert.match(skills, /Do not forecast/);
  assert.match(skills, /monthly-sales-review/);
  assert.match(skills, /First call get_sales_overview/);
  assert.match(skills, /return \{ skills: \[dashboard, monthly, company\] \}/);
  assert.doesNotMatch(worker, /registerTool\("forecast|registerAppTool\(server, "forecast/);
});
