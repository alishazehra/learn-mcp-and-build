import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildListOrdersQuery, buildSalesSummaryQuery } from "../src/db/sales-queries.ts";
import { previousRange, topCustomerQuery, topProductQuery, totalsQuery } from "../src/db/sales-overview.ts";

const read = (relativePath) => readFileSync(new URL(relativePath, import.meta.url), "utf8");
const workerSource = read("../src/index.ts");
const querySource = read("../src/db/sales-queries.ts");
const createOrderSource = read("../src/db/create-order.ts");
const policySource = read("../db/migrations/0002_tenant_row_security.sql");
const semanticMigration = read("../db/migrations/0003_semantic_search.sql");

function assertAllBusinessToolsUseTenantTransaction(worker) {
  const findRegistration = (name) => {
    const positions = [
      worker.indexOf(`registerAppTool(server, "${name}"`),
      worker.indexOf(`server.registerTool("${name}"`),
    ].filter((position) => position !== -1);
    return positions.length > 0 ? Math.min(...positions) : -1;
  };
  const nextRegistration = (start) => {
    const positions = [
      worker.indexOf("server.registerTool(", start + 1),
      worker.indexOf("registerAppTool(server,", start + 1),
    ].filter((position) => position !== -1);
    return positions.length > 0 ? Math.min(...positions) : worker.length;
  };
  const sharedHandlers = [
    ["list_customers", "listCustomers", "listCustomerOptions"],
    ["list_products", "listProducts", "listProductOptions"],
    ["list_orders", "listOrders", "listOrderOptions"],
  ];
  for (const [name, handlerName, optionsName] of sharedHandlers) {
    const start = findRegistration(name);
    assert.notEqual(start, -1, `missing business tool ${name}`);
    assert.match(worker.slice(start, worker.indexOf(";", start)), new RegExp(`, ${optionsName}, ${handlerName}\\)`));
    const handlerStart = worker.indexOf(`const ${handlerName} = async`);
    const handlerEnd = worker.indexOf(`const ${optionsName}`, handlerStart);
    const block = worker.slice(handlerStart, handlerEnd);
    assert.match(block, /inCompany\(tenant, env,/, `${name} was moved outside withTenant`);
  }
  for (const name of ["get_sales_overview", "get_sales_summary", "create_order", "get_order", "get_schema"]) {
    const start = findRegistration(name);
    assert.notEqual(start, -1, `missing business tool ${name}`);
    assert.match(worker.slice(start, nextRegistration(start)), /inCompany\(tenant, env,/,
      `${name} was moved outside withTenant`);
  }
  for (const name of ["create_customer", "create_product"]) {
    const start = worker.indexOf(`server.registerTool("${name}"`);
    assert.notEqual(start, -1, `missing business tool ${name}`);
    const next = worker.indexOf("server.registerTool(", start + 1);
    const block = worker.slice(start, next === -1 ? worker.length : next);
    assert.match(block, /inCompany\(tenant, env,/);
    assert.match(block, /createCustomerForTenant\(client, tenant\.orgId, parsed\.data\)|createProductForTenant\(client, tenant\.orgId, parsed\.data, embedding\)/,
      `${name} must take org_id only from the resolved tenant`);
  }
  const memberTool = worker.slice(worker.indexOf('server.registerTool("list_company_members"'));
  assert.match(memberTool, /WHERE member\.organization_id = \?1/,
    "the D1-only member tool must retain its authenticated company filter");
}

function assertQueryTenantPredicates(worker, queries, orderWrites) {
  assert.match(worker, /FROM customers WHERE org_id = \$1/, "list_customers must filter by org_id");
  assert.match(worker, /FROM products WHERE org_id = \$1/, "list_products must filter by org_id");
  assert.match(worker, /WHERE o\.org_id = \$1 AND o\.id = \$2 LIMIT 1/,
    "get_order must scope the order lookup");
  assert.match(worker, /WHERE i\.org_id = \$1 AND i\.order_id = \$2/,
    "get_order must scope its line lookup");
  assert.equal((queries.match(/const predicates = \["o\.org_id = \$1"\]/g) ?? []).length, 2,
    "list_orders and get_sales_summary must each bind an org_id predicate");
  assert.match(orderWrites, /WHERE org_id = \$1 AND id = \$2/,
    "create_order must verify the customer inside the tenant");
  assert.match(orderWrites, /WHERE org_id = \$1 AND id = ANY\(\$2::uuid\[\]\)/,
    "create_order must verify products inside the tenant");
}

function assertRlsPolicies(sql) {
  for (const table of ["customers", "products", "orders", "order_items"]) {
    const start = sql.indexOf(`CREATE POLICY tenant_isolation_${table} ON public.${table}`);
    assert.notEqual(start, -1, `missing tenant policy for ${table}`);
    const end = sql.indexOf(";", start);
    const definition = sql.slice(start, end === -1 ? sql.length : end + 1);
    const policy = new RegExp(
      `CREATE POLICY tenant_isolation_${table} ON public\\.${table}[\\s\\S]*?FOR ALL[\\s\\S]*?USING \\(org_id = current_setting\\('app\\.tenant_id', true\\)\\)[\\s\\S]*?WITH CHECK \\(org_id = current_setting\\('app\\.tenant_id', true\\)\\)`,
    );
    assert.match(definition, policy, `${table} must have fail-closed USING and WITH CHECK tenant policies`);
  }
}

function assertCompiledQueryTenantScope(query, name) {
  assert.match(query.text, /WHERE\s+o\.org_id = \$1/, `${name} SQL must include a bound organization predicate in WHERE`);
  assert.equal(query.values[0], "org_query_check", `${name} must bind the verified tenant first`);
}

test("static query and transaction checks cover every business tool", () => {
  assertAllBusinessToolsUseTenantTransaction(workerSource);
  assertQueryTenantPredicates(workerSource, querySource, createOrderSource);
  assertRlsPolicies(policySource);
  assertCompiledQueryTenantScope(buildListOrdersQuery("org_query_check", {}), "list_orders");
  for (const groupBy of ["month", "product", "customer"]) {
    assertCompiledQueryTenantScope(buildSalesSummaryQuery("org_query_check", { groupBy }), `get_sales_summary:${groupBy}`);
  }
  const current = { from: "2026-01-01T00:00:00.000Z", to: "2026-01-31T23:59:59.999Z" };
  for (const [name, built] of [
    ["overview totals", totalsQuery("org_query_check", current, previousRange(current))],
    ["overview top product", topProductQuery("org_query_check", current)],
    ["overview top customer", topCustomerQuery("org_query_check", current)],
  ]) {
    assert.match(built.text, /o\.org_id = \$1/, `${name} must bind the verified tenant`);
    assert.equal(built.values[0], "org_query_check", `${name} must bind the verified tenant first`);
  }
});

test("pgvector search tables use forced tenant RLS and the migration creates dimensioned indexes", () => {
  for (const table of ["policy_documents", "policy_passages"]) {
    assert.match(semanticMigration, new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY`));
    assert.match(semanticMigration, new RegExp(`ALTER TABLE public\\.${table} FORCE ROW LEVEL SECURITY`));
    assert.match(semanticMigration, new RegExp(
      `CREATE POLICY tenant_isolation_${table} ON public\\.${table}[\\s\\S]*?USING \\(org_id = current_setting\\('app\\.tenant_id', true\\)\\)[\\s\\S]*?WITH CHECK \\(org_id = current_setting\\('app\\.tenant_id', true\\)\\)`,
    ));
  }
  assert.match(semanticMigration, /description_embedding vector\(1024\)/);
  assert.match(semanticMigration, /embedding vector\(1024\) NOT NULL/);
  assert.match(semanticMigration, /products_description_embedding_hnsw[\s\S]*?vector_cosine_ops/);
  assert.match(semanticMigration, /policy_passages_embedding_hnsw[\s\S]*?vector_cosine_ops/);
});

test("security checks detect each temporarily planted bug", () => {
  const withCheckBug = policySource.replace(
    "WITH CHECK (org_id = current_setting('app.tenant_id', true))",
    "WITH CHECK (true)",
  );
  assert.notEqual(withCheckBug, policySource);
  assert.throws(() => assertRlsPolicies(withCheckBug), /fail-closed USING and WITH CHECK/);

  const transactionBug = workerSource.replace(
    "const rows = await inCompany(tenant, env, async (client) => {",
    "const rows = await bypassTenant(tenant, env, async (client) => {",
  );
  assert.notEqual(transactionBug, workerSource);
  assert.throws(() => assertAllBusinessToolsUseTenantTransaction(transactionBug), /moved outside withTenant/);

  const queryBug = querySource.replace(
    'const predicates = ["o.org_id = $1"];',
    'const predicates = ["TRUE"];',
  );
  assert.notEqual(queryBug, querySource);
  assert.throws(
    () => assertQueryTenantPredicates(workerSource, queryBug, createOrderSource),
    /must each bind an org_id predicate/,
  );
  const compiledOrderQuery = buildListOrdersQuery("org_query_check", {});
  const unscopedCompiledQuery = {
    ...compiledOrderQuery,
    text: compiledOrderQuery.text.replace("WHERE o.org_id = $1", "WHERE TRUE"),
  };
  assert.throws(() => assertCompiledQueryTenantScope(unscopedCompiledQuery, "planted missing-org_id query"),
    /must include a bound organization predicate in WHERE/);
});
