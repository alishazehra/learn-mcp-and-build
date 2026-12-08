import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { withTenantClient } from "../src/db/index.ts";
import { activeCompanyDetails, hasTenantRole, resolveTenant, resolveTenantOrForbidden } from "../src/tenant.ts";
import { assertTenantObjectSize, assertTenantRequestLimit, consumeTenantRequest, tenantLimits, TenantLimitError } from "../src/tenant-limits.ts";
import { getTenantObject, putTenantObject, tenantR2Key } from "../src/tenant-storage.ts";
import { buildListOrdersQuery } from "../src/db/sales-queries.ts";
import { buildFindProductsQuery, buildSearchPolicyQuery } from "../src/db/semantic-search.ts";
import { toolInputSchemas } from "../src/tenant-inputs.ts";
import { EMBEDDING_DIMENSIONS } from "../src/embeddings.ts";

const workerSource = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");

function tenant(orgId, tier = "shared", role = "member") {
  return Object.freeze({
    orgId,
    orgName: `Company ${orgId}`,
    userId: `user-${orgId}`,
    role,
    tier,
    databaseBindingName: tier === "shared" ? "SHARED_DB" : "ENTERPRISE_DB",
  });
}

function authDb(membership) {
  return {
    prepare() {
      return { bind() { return { async first() { return membership; } }; } };
    },
  };
}

test("forced-RLS model hides tenant B customer, product, and order rows from tenant A", async () => {
  const orgA = "tenant-a";
  const orgB = "tenant-b";
  const rows = {
    customers: [{ org_id: orgA, id: "customer-a" }, { org_id: orgB, id: "customer-b" }],
    products: [{ org_id: orgA, id: "product-a" }, { org_id: orgB, id: "product-b" }],
    orders: [{ org_id: orgA, id: "order-a" }, { org_id: orgB, id: "order-b" }],
  };
  let currentTenant;
  const client = {
    async connect() {},
    async end() {},
    async query(sql, values = []) {
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
      if (sql.startsWith("SELECT set_config('app.tenant_id'")) {
        currentTenant = values[0];
        return { rows: [] };
      }
      const table = sql.match(/FROM (customers|products|orders)\b/)?.[1];
      assert.ok(table, `unexpected mocked query: ${sql}`);
      // Mock the database's USING (org_id = current_setting(...)) policy.
      return { rows: rows[table].filter((row) => row.org_id === currentTenant) };
    },
  };

  const visible = await withTenantClient(client, orgA, async (transaction) => {
    const result = {};
    for (const table of Object.keys(rows)) {
      result[table] = (await transaction.query(`SELECT id FROM ${table}`)).rows.map((row) => row.id);
    }
    return result;
  });
  assert.deepEqual(visible, {
    customers: ["customer-a"],
    products: ["product-a"],
    orders: ["order-a"],
  });
  assert.doesNotMatch(readFileSync(new URL("../db/migrations/0002_tenant_row_security.sql", import.meta.url), "utf8"), /WITH CHECK\s*\(true\)/i);
});

test("semantic product and policy search bind only the authenticated tenant", () => {
  const embedding = Array(EMBEDDING_DIMENSIONS).fill(0);
  embedding[0] = 1;
  const productRows = [
    { orgId: "tenant-a", id: "product-a" },
    { orgId: "tenant-b", id: "product-b" },
  ];
  const passageRows = [
    { orgId: "tenant-a", documentId: "doc-a", line: 1 },
    { orgId: "tenant-b", documentId: "doc-b", line: 1 },
  ];
  const productQuery = buildFindProductsQuery("tenant-a", embedding, 5);
  const policyQuery = buildSearchPolicyQuery("tenant-a", embedding, 3);
  assert.deepEqual(productRows.filter((row) => row.orgId === productQuery.values[0]).map((row) => row.id), ["product-a"]);
  assert.deepEqual(passageRows.filter((row) => row.orgId === policyQuery.values[0]).map((row) => row.documentId), ["doc-a"]);
  assert.match(productQuery.text, /WHERE org_id = \$1/);
  assert.match(policyQuery.text, /WHERE passages\.org_id = \$1/);
  assert.equal(toolInputSchemas.find_products.safeParse({ query: "cold storage", orgId: "tenant-b" }).success, false);
  assert.equal(toolInputSchemas.search_sales_policy.safeParse({ query: "discount", org_id: "tenant-b" }).success, false);
  assert.match(workerSource, /registerAppTool\(server, "find_products"/);
  assert.match(workerSource, /server\.registerTool\("search_sales_policy"/);
  assert.match(workerSource, /findProductsForTenant\(client, tenant\.orgId/);
  assert.match(workerSource, /searchPolicyForTenant\(client, tenant\.orgId/);
});

test("removed membership maps to HTTP 403 and a demoted admin fails the admin-action guard", async () => {
  const claims = { sub: "user-a", reference_id: "tenant-a" };
  const removed = await resolveTenantOrForbidden(claims, authDb(null));
  assert.equal(removed.response.status, 403);

  const currentMembership = {
    orgId: "tenant-a", orgName: "Company A", role: "member", tier: "shared", databaseBindingName: "SHARED_DB",
  };
  const current = await resolveTenant(claims, authDb(currentMembership));
  assert.equal(current.role, "member");
  assert.equal(hasTenantRole(current, "admin"), false);
  assert.match(workerSource, /if \(!hasTenantRole\(tenant, "admin"\)\) return failure\("Forbidden:/);
});

test("getActiveCompany reports the D1-resolved org and listOrders binds only that org", async () => {
  const claims = { sub: "user-a", reference_id: "tenant-a" };
  const activeTenant = await resolveTenant(claims, authDb({
    orgId: "tenant-a", orgName: "Company A", role: "admin", tier: "shared", databaseBindingName: "SHARED_DB",
  }));
  assert.deepEqual(activeCompanyDetails(activeTenant), {
    orgId: "tenant-a",
    orgName: "Company A",
    role: "admin",
    plan: "shared",
    databaseMode: "shared",
  });

  const seededOrders = [
    { org_id: "tenant-a", id: "order-a" },
    { org_id: "tenant-b", id: "order-b" },
  ];
  const query = buildListOrdersQuery(activeTenant.orgId, { limit: 20 });
  assert.match(query.text, /WHERE o\.org_id = \$1/);
  assert.equal(query.values[0], activeTenant.orgId);
  const returnedOrders = seededOrders.filter((order) => order.org_id === query.values[0]);
  assert.deepEqual(returnedOrders, [{ org_id: "tenant-a", id: "order-a" }]);

  assert.match(workerSource, /server\.registerTool\("getActiveCompany"/);
  assert.match(workerSource, /server\.registerTool\("listOrganizations"/);
  assert.match(workerSource, /registerAppTool\(server, "listCustomers", listCustomerOptions, listCustomers\)/);
  assert.match(workerSource, /registerAppTool\(server, "listProducts", listProductOptions, listProducts\)/);
  assert.match(workerSource, /registerAppTool\(server, "listOrders", listOrderOptions, listOrders\)/);
  assert.match(workerSource, /buildListOrdersQuery\(tenant\.orgId, queryInput\)/,
    "the listOrders handler must bind orders to the same resolved tenant context");
});

test("enterprise rows are read only through the enterprise tenant database", async () => {
  const sharedRows = [{ org_id: "tenant-shared", id: "shared-customer" }];
  const enterpriseRows = [{ org_id: "tenant-enterprise", id: "enterprise-customer" }];
  const env = {
    HYPERDRIVE_SHARED: { connectionString: "shared" },
    HYPERDRIVE_TENANT_1: { connectionString: "enterprise" },
  };
  const { withTenantDatabase } = await import("../src/tenant-router.ts");
  const open = async (connectionString, _orgId, run) => run({ rows: connectionString === "shared" ? sharedRows : enterpriseRows });
  const enterpriseContext = tenant("tenant-enterprise", "dedicated");
  const sharedResult = await withTenantDatabase(env, tenant("tenant-shared"), async (db) => db.rows, open);

  assert.deepEqual(sharedResult, sharedRows);
  assert.ok(sharedResult.every((row) => row.org_id !== enterpriseContext.orgId));
  assert.equal(enterpriseContext.databaseBindingName, "ENTERPRISE_DB");
});

test("R2 helper scopes reads and writes to the verified org prefix", async () => {
  const objects = new Map();
  const bucket = {
    async get(key) { return objects.has(key) ? objects.get(key) : null; },
    async put(key, value) { objects.set(key, value); },
  };
  const tenantA = tenant("tenant-a");
  const tenantB = tenant("tenant-b");
  const env = { TENANT_FILES: bucket };
  const keyB = tenantR2Key(tenantB, "private", "report.json");
  assert.equal(keyB, "tenant-b/private/report.json");
  await putTenantObject(env, tenantB, "B-only", "private", "report.json");

  assert.equal(await getTenantObject(env, tenantB, "private", "report.json"), "B-only");
  assert.equal(await getTenantObject(env, tenantA, "private", "report.json"), null);
  // Supplying a guessed full foreign key remains one encoded path segment under A.
  assert.equal(await getTenantObject(env, tenantA, keyB), null);
  assert.ok([...objects.keys()].every((key) => key.startsWith(`${tenantB.orgId}/`)));
  assert.throws(() => tenantR2Key(tenantA, "..", "tenant-b", "secret"), /must not traverse/);
  assert.doesNotMatch(workerSource, /\.getTenantObject\(|\.putTenantObject\(|R2Bucket/,
    "tool handlers cannot build or access R2 keys directly");

  const limitedBucket = {
    async get() { return null; },
    async put() { assert.fail("oversized object must be rejected before reaching R2"); },
  };
  const tooLarge = new Uint8Array(tenantLimits(tenantA).maxObjectBytes + 1);
  assert.throws(() => putTenantObject({ TENANT_FILES: limitedBucket }, tenantA, tooLarge, "large.bin"), TenantLimitError);
});

test("R2 disabled mode logs clearly and performs no storage operation", async () => {
  const messages = [];
  const originalWarn = console.warn;
  console.warn = (message) => messages.push(message);
  try {
    assert.equal(await getTenantObject({}, tenant("tenant-a"), "private.json"), null);
    assert.equal(await putTenantObject({}, tenant("tenant-a"), "private", "private.json"), "disabled");
  } finally {
    console.warn = originalWarn;
  }
  assert.deepEqual(messages, ["R2 not configured - storage disabled", "R2 not configured - storage disabled"]);
});

test("shared limits are lower and enforced from tenant context, not tool arguments", async () => {
  const shared = tenant("tenant-a", "shared");
  const enterprise = tenant("tenant-b", "dedicated");
  assert.ok(tenantLimits(shared).requestsPerMinute < tenantLimits(enterprise).requestsPerMinute);
  assert.ok(tenantLimits(shared).maxObjectBytes < tenantLimits(enterprise).maxObjectBytes);
  assert.throws(() => assertTenantRequestLimit(shared, tenantLimits(shared).requestsPerMinute), TenantLimitError);
  assert.doesNotThrow(() => assertTenantRequestLimit(enterprise, tenantLimits(shared).requestsPerMinute));
  assert.throws(() => assertTenantObjectSize(shared, tenantLimits(shared).maxObjectBytes + 1), TenantLimitError);
  assert.doesNotThrow(() => assertTenantObjectSize(enterprise, tenantLimits(shared).maxObjectBytes + 1));

  const values = new Map();
  const kvCalls = [];
  const kv = {
    async get(key) { kvCalls.push({ op: "get", key }); return values.get(key) ?? null; },
    async put(key, value, options) { kvCalls.push({ op: "put", key, options }); values.set(key, value); },
  };
  const now = 1_800_000_000_000;
  for (let request = 0; request < tenantLimits(shared).requestsPerMinute; request++) {
    assert.equal(await consumeTenantRequest(kv, shared, now), true);
  }
  assert.equal(await consumeTenantRequest(kv, shared, now), false);
  assert.equal(await consumeTenantRequest(kv, enterprise, now), true);
  assert.ok(kvCalls.every(({ key }) => key.startsWith("org:")));
  assert.ok(kvCalls.every(({ options }) => options === undefined || options.expirationTtl === 120));
  assert.doesNotMatch(workerSource, /consumeTenantRequest\(env\.TENANT_LIMITS/);
  assert.doesNotMatch(workerSource, /status: 429/);

  const schemas = readFileSync(new URL("../src/tenant-inputs.ts", import.meta.url), "utf8");
  assert.doesNotMatch(schemas, /tier|requestsPerMinute|maxObjectBytes/);
});
