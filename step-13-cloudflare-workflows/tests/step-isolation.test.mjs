import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const config = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8").replace(/^\uFEFF/, ""));

test("Step 13 configures its auth database and UserState Durable Object", () => {
  assert.equal(config.name, "learn-mcp-step-13");
  assert.equal(config.d1_databases[0].database_name, "learn-mcp-step-13-auth");
  assert.equal(config.env.development.d1_databases[0].database_name, "learn-mcp-step-13-auth");
  assert.equal(config.d1_databases[0].binding, "AUTH_DB");
  assert.equal(config.d1_databases[0].database_id, "02c4e26e-f3b1-4e88-88ba-3be8807192c2");
  assert.equal(config.env.development.d1_databases[0].database_id, config.d1_databases[0].database_id);
  assert.deepEqual(config.hyperdrive, [
    { binding: "SHARED_DB", id: "187abe8569d24b4d952d4445921c97fe" },
    { binding: "ENTERPRISE_DB", id: "8ac67ce9187d431bafc57fcccb4bb082" },
  ]);
  assert.deepEqual(config.env.development.hyperdrive, config.hyperdrive);
  assert.deepEqual(config.workflows, [
    { name: "learn-mcp-step-13-sales-reports", binding: "SALES_REPORTS", class_name: "SalesReportWorkflow" },
  ]);
  assert.deepEqual(config.env.development.workflows, [
    { name: "learn-mcp-step-13-development-sales-reports", binding: "SALES_REPORTS", class_name: "SalesReportWorkflow" },
  ]);
  assert.equal(config.ai.binding, "AI");
  assert.equal(config.env.development.ai.binding, "AI");
  assert.ok(config.durable_objects.bindings.some(({ name, class_name }) => name === "USER_STATE" && class_name === "UserState"));
  assert.ok(config.migrations.some(({ tag, new_sqlite_classes }) => tag === "v1" && new_sqlite_classes.includes("UserState")));

  const configText = JSON.stringify(config);
  for (const step07Id of [
    "66852ae5-0008-464b-b72b-9d4b2a11a2c2",
    "af4e7a72f6754f4194356b3c64ed41c0",
    "e1ade312f393492994c63e9f4f143f9b",
    "5337cca268634cbd91b9f98d885da703",
    "9e14ea1b416c455baf6071e68de93f46",
  ]) assert.ok(!configText.includes(step07Id), "Step 13 must not bind a Step 07 resource");
});
