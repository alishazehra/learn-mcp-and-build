import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const worker = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");

function toolBlock(name) {
  const start = worker.indexOf(`registerAppTool(server, "${name}"`);
  assert.notEqual(start, -1, `${name} must be registered as an app tool`);
  const ends = [
    worker.indexOf("registerAppTool(server,", start + 1),
    worker.indexOf("server.registerTool(", start + 1),
  ].filter((position) => position !== -1);
  return worker.slice(start, ends.length ? Math.min(...ends) : worker.length);
}

test("each intent picks its own widget and never another", () => {
  const cases = [
    ["list_products", "stockTable", ["reorderForm", "purchaseOrderCard", "kpiDashboard"]],
    ["open_reorder_form", "reorderForm", ["stockTable", "purchaseOrderCard", "kpiDashboard"]],
    ["list_purchase_orders", "purchaseOrderCard", ["stockTable", "reorderForm", "kpiDashboard"]],
    ["get_inventory_dashboard", "kpiDashboard", ["stockTable", "reorderForm", "purchaseOrderCard"]],
  ];
  for (const [tool, expected, wrong] of cases) {
    const block = toolBlock(tool);
    assert.match(block, new RegExp(`widgetUris\\.${expected}`), `${tool} should show ${expected}`);
    for (const other of wrong) {
      assert.doesNotMatch(block, new RegExp(`widgetUris\\.${other}`), `${tool} must not show ${other}`);
    }
  }
});

test("tool descriptions carry the words users say for each intent", () => {
  const intents = [
    ["list_products", /stock/i],
    ["list_products", /low/i],
    ["open_reorder_form", /reorder/i],
    ["list_purchase_orders", /purchase order/i],
    ["get_inventory_dashboard", /dashboard/i],
    ["get_inventory_dashboard", /overview/i],
  ];
  for (const [tool, pattern] of intents) {
    assert.match(toolBlock(tool), pattern, `${tool} should mention ${pattern}`);
  }
});
