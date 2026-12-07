import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const config = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8").replace(/^\uFEFF/, ""));

test("Step 17 configures its auth database and UserState Durable Object", () => {
  assert.equal(config.name, "learn-mcp-step-17");
  assert.equal(config.d1_databases[0].database_name, "learn-mcp-step-17-auth");
  assert.equal(config.env.development.d1_databases[0].database_name, "learn-mcp-step-17-auth");
  assert.equal(config.d1_databases[0].binding, "AUTH_DB");
  assert.equal(config.d1_databases[0].database_id, "d3359889-95c1-468f-bfc2-61167954827c");
  assert.equal(config.env.development.d1_databases[0].database_id, config.d1_databases[0].database_id);
  // Account limits: Step 17 deliberately reuses Step 16's Neon branch and Hyperdrive configs.
  assert.deepEqual(config.hyperdrive, [
    { binding: "HYPERDRIVE_SHARED", id: "c40078774d73431d8f419bd20afe62b5" },
    { binding: "HYPERDRIVE_TENANT_1", id: "95b15bce9cc74078a30c89cbd82eab43" },
  ]);
  assert.deepEqual(config.env.development.hyperdrive, config.hyperdrive);
  assert.deepEqual(config.workflows, [
    { name: "learn-mcp-step-17-sales-reports", binding: "SALES_REPORTS", class_name: "SalesReportWorkflow" },
  ]);
  assert.deepEqual(config.queues.producers, [{ binding: "BUSINESS_EVENTS", queue: "learn-mcp-step-17-events" }]);
  assert.deepEqual(config.queues.consumers, [{
    queue: "learn-mcp-step-17-events", max_batch_size: 10, max_batch_timeout: 5,
    max_retries: 5, dead_letter_queue: "learn-mcp-step-17-events-dlq",
  }]);
  assert.deepEqual(config.env.development.workflows, [
    { name: "learn-mcp-step-17-development-sales-reports", binding: "SALES_REPORTS", class_name: "SalesReportWorkflow" },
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
  ]) assert.ok(!configText.includes(step07Id), "Step 17 must not bind a Step 07 resource");
});
