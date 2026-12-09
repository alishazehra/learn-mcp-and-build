import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("Step 21 uses stateless MCP SDK v2 and authenticated selected-company identity", () => {
  const worker = source("../src/index.ts");
  const auth = source("../src/auth.ts");
  const tenant = source("../src/tenant.ts");

  assert.match(worker, /from "agents\/mcp\/server"/);
  assert.match(worker, /from "@modelcontextprotocol\/server"/);
  assert.match(worker, /from "zod"/);
  assert.match(worker, /createMcpHandler\(\(\) => createStockroomServer\(tenant, env, ctx\)/);
  assert.doesNotMatch(worker, /PROTOCOL_VERSION|dispatchMcp|rpcResult/);
  assert.match(worker, /resolveTenantOrForbidden\(claims, env\.AUTH_DB\)/);
  assert.match(tenant, /claims\.reference_id/);
  assert.match(tenant, /membershipQuery\("organization_id", "user_id"\)/);
  assert.match(tenant, /membershipQuery\("organizationId", "userId"\)/);
  assert.doesNotMatch(worker, /DATABASE_URL/);

  for (const tool of [
    "list_products", "get_stock_level", "update_stock", "list_suppliers",
    "create_purchase_order", "list_purchase_orders", "approve_purchase_order",
    "start_csv_import", "get_import_status",
    "get_my_plan", "upgrade_plan",
  ]) {
    assert.match(worker, new RegExp(`(?:server\\.registerTool\\("${tool}"|registerAppTool\\(server, "${tool}")`), `${tool} must be registered`);
  }
  assert.match(worker, /inCompany\(tenant, env,/);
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
  // Inventory tools reach business data only through the tenant helper.
  assert.match(worker, /inCompany\(tenant, env, \(client\) =>/);
  assert.match(worker, /inCompany\(tenant, env, async \(client\) =>/);
  assert.doesNotMatch(worker, /console\.(log|error|warn|info)\([^\n]*(?:payload|email|customerName|authorization)/i);
});
