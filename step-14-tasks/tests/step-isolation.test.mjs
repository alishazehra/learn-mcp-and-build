import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const config = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8").replace(/^\uFEFF/, ""));

test("Step 14 configures its auth database and UserState Durable Object", () => {
  assert.equal(config.name, "learn-mcp-step-14");
  assert.equal(config.d1_databases[0].database_name, "learn-mcp-step-14-auth");
  assert.equal(config.env.development.d1_databases[0].database_name, "learn-mcp-step-14-auth");
  assert.equal(config.d1_databases[0].binding, "AUTH_DB");
  assert.equal(config.d1_databases[0].database_id, "9ae9f9f0-0a4f-4b1c-adb3-298765e53cdf");
  assert.equal(config.env.development.d1_databases[0].database_id, config.d1_databases[0].database_id);
  assert.deepEqual(config.hyperdrive, [
    { binding: "SHARED_DB", id: "d8b9e8fac1ae49a9a97b866c2c487741" },
    { binding: "ENTERPRISE_DB", id: "d8b9e8fac1ae49a9a97b866c2c487741" },
  ]);
  assert.deepEqual(config.env.development.hyperdrive, config.hyperdrive);
  assert.deepEqual(config.workflows, [
    { name: "learn-mcp-step-14-sales-reports", binding: "SALES_REPORTS", class_name: "SalesReportWorkflow" },
  ]);
  assert.deepEqual(config.env.development.workflows, [
    { name: "learn-mcp-step-14-development-sales-reports", binding: "SALES_REPORTS", class_name: "SalesReportWorkflow" },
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
  ]) assert.ok(!configText.includes(step07Id), "Step 14 must not bind a Step 07 resource");
});
