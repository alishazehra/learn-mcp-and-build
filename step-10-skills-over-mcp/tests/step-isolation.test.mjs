import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const config = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8").replace(/^\uFEFF/, ""));

test("Step 10 has its own named D1 and KV resources", () => {
  assert.equal(config.name, "learn-mcp-step-10");
  assert.equal(config.d1_databases[0].database_name, "learn-mcp-step-10-auth");
  assert.equal(config.env.development.d1_databases[0].database_name, "learn-mcp-step-10-auth");
  assert.equal(config.d1_databases[0].database_id, "21611b47-b4ae-4a01-80b3-ceb92c2336b1");
  assert.equal(config.env.development.d1_databases[0].database_id, config.d1_databases[0].database_id);
  assert.equal(config.kv_namespaces[0].id, "7ce1587c2dd74c00b951477cb08a1a3a");
  assert.equal(config.env.development.kv_namespaces[0].id, config.kv_namespaces[0].id);
  assert.equal(config.ai.binding, "AI");
  assert.equal(config.env.development.ai.binding, "AI");

  const configText = JSON.stringify(config);
  for (const step07Id of [
    "66852ae5-0008-464b-b72b-9d4b2a11a2c2",
    "af4e7a72f6754f4194356b3c64ed41c0",
    "e1ade312f393492994c63e9f4f143f9b",
    "5337cca268634cbd91b9f98d885da703",
    "9e14ea1b416c455baf6071e68de93f46",
  ]) assert.ok(!configText.includes(step07Id), "Step 10 must not bind a Step 07 resource");
});
