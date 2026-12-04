import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("Step 06 uses stateless MCP SDK v2 and authenticated selected-company identity", () => {
  const worker = source("../src/index.ts");
  const auth = source("../src/auth.ts");

  assert.match(worker, /from "agents\/mcp\/server"/);
  assert.match(worker, /from "@modelcontextprotocol\/server"/);
  assert.match(worker, /from "zod"/);
  assert.match(worker, /createMcpHandler\(\(\) => createSalesMcpServer\(identity, env\)/);
  assert.doesNotMatch(worker, /PROTOCOL_VERSION|dispatchMcp|rpcResult/);
  assert.match(worker, /claims\.reference_id/);
  assert.match(worker, /member\.user_id = \?1 AND member\.organization_id = \?2/);
  assert.doesNotMatch(worker, /DATABASE_URL/);
  assert.match(worker, /server\.registerTool\("list_orders"/);
  assert.match(worker, /server\.registerTool\("get_sales_summary"/);
  assert.match(worker, /server\.registerTool\("create_order"/);
  assert.match(worker, /createOrderForTenant\(client, identity\.organizationId, parsed\.data\)/);
  assert.match(worker, /inCompany\(identity, env, async \(client\) =>/);
  assert.match(auth, /customAccessTokenClaims: \(\{ referenceId \}\) => referenceId \? \{ reference_id: referenceId \}/);
  assert.match(auth, /consentReferenceId: async \(\{ session \}\)/);
});

test("business database access sets selected tenant in a transaction on each request", () => {
  const database = source("../src/db/index.ts");
  assert.match(database, /new Client\(\{ connectionString \}\)/);
  assert.match(database, /await client\.query\("BEGIN"\)/);
  assert.match(database, /set_config\('app\.tenant_id', \$1, true\)/);
  assert.match(database, /await client\.query\("COMMIT"\)/);
  assert.match(database, /await client\.query\("ROLLBACK"\)/);
  assert.match(database, /await client\.end\(\)/);

  const worker = source("../src/index.ts");
  for (const toolName of ["list_customers", "list_products", "list_orders", "get_sales_summary", "create_order", "get_order", "get_schema"]) {
    const start = worker.indexOf(`server.registerTool("${toolName}"`);
    assert.notEqual(start, -1, `${toolName} must remain registered`);
    const next = worker.indexOf("server.registerTool(", start + 1);
    const tool = worker.slice(start, next === -1 ? worker.length : next);
    assert.match(tool, /inCompany\(identity, env,/, `${toolName} must run inside withTenant`);
  }
  assert.doesNotMatch(worker, /console\.(log|error|warn|info)/);
});
