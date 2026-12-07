import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("Step 15 uses stateless MCP SDK v2 and authenticated selected-company identity", () => {
  const worker = source("../src/index.ts");
  const auth = source("../src/auth.ts");
  const tenant = source("../src/tenant.ts");

  assert.match(worker, /from "agents\/mcp\/server"/);
  assert.match(worker, /from "@modelcontextprotocol\/server"/);
  assert.match(worker, /from "zod"/);
  assert.match(worker, /createMcpHandler\(\(\) => createSalesMcpServer\(tenant, env, ctx\)/);
  assert.doesNotMatch(worker, /PROTOCOL_VERSION|dispatchMcp|rpcResult/);
  assert.match(worker, /resolveTenantOrForbidden\(claims, env\.AUTH_DB\)/);
  assert.match(tenant, /claims\.reference_id/);
  assert.match(tenant, /membershipQuery\("organization_id", "user_id"\)/);
  assert.match(tenant, /membershipQuery\("organizationId", "userId"\)/);
  assert.doesNotMatch(worker, /DATABASE_URL/);
  assert.match(worker, /registerAppTool\(server, "list_orders"/);
  assert.match(worker, /registerAppTool\(server, "get_sales_summary"/);
  assert.match(worker, /server\.registerTool\("create_order"/);
  assert.match(worker, /server\.registerTool\("create_customer"/);
  assert.match(worker, /server\.registerTool\("create_product"/);
  assert.match(worker, /createOrderForTenant\(client, tenant\.orgId, parsed\.data, threshold, createTenantEnvelope\(tenant\)\)/);
  assert.match(worker, /inCompany\(tenant, env, async \(client\) =>/);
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
  for (const [toolName, handlerName, optionsName] of [
    ["list_customers", "listCustomers", "listCustomerOptions"],
    ["list_products", "listProducts", "listProductOptions"],
    ["list_orders", "listOrders", "listOrderOptions"],
  ]) {
    const registration = toolName === "list_orders"
      ? `registerAppTool(server, "${toolName}"`
      : `server.registerTool("${toolName}"`;
    const start = worker.indexOf(registration);
    assert.notEqual(start, -1, `${toolName} must remain registered`);
    assert.match(worker.slice(start, worker.indexOf(";", start)), new RegExp(`, ${handlerName}\\)`));
    const handlerStart = worker.indexOf(`const ${handlerName} = async`);
    const handlerEnd = worker.indexOf(`const ${optionsName}`, handlerStart);
    const tool = worker.slice(handlerStart, handlerEnd);
    assert.match(tool, /inCompany\(tenant, env,/, `${toolName} must run inside withTenant`);
  }
  for (const toolName of ["get_sales_summary", "create_order", "create_customer", "create_product", "get_order", "get_schema"]) {
    const registration = toolName === "get_sales_summary"
      ? `registerAppTool(server, "${toolName}"`
      : `server.registerTool("${toolName}"`;
    const start = worker.indexOf(registration);
    assert.notEqual(start, -1, `${toolName} must remain registered`);
    const next = worker.indexOf("server.registerTool(", start + 1);
    assert.match(worker.slice(start, next === -1 ? worker.length : next), /inCompany\(tenant, env,/,
      `${toolName} must run inside withTenant`);
  }
  assert.doesNotMatch(worker, /console\.(log|error|warn|info)\([^\n]*(?:payload|email|customerName|authorization)/i);
});
