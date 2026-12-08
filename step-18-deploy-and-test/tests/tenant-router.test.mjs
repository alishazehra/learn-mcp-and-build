import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { resolveTenant } from "../src/tenant.ts";
import { withTenantDatabase } from "../src/tenant-router.ts";

const source = readFileSync(new URL("../src/tenant-router.ts", import.meta.url), "utf8");
const migration = readFileSync(new URL("../migrations/0004_tenant_registry.sql", import.meta.url), "utf8");
const worker = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");

function d1(tier, databaseBindingName) {
  return {
    prepare(sql) {
      assert.match(sql, /JOIN tenants ON tenants\.org_id = member\.organization_id/);
      return { bind() { return { async first() {
        return { orgId: "org-a", orgName: "Org A", role: "member", tier, databaseBindingName };
      } }; } };
    },
  };
}

test("shared and enterprise tenants resolve to their trusted D1-selected Hyperdrive bindings", async () => {
  const shared = await resolveTenant({ sub: "user-a", reference_id: "org-a" }, d1("shared", "SHARED_DB"));
  const enterprise = await resolveTenant({ sub: "user-a", reference_id: "org-a" }, d1("dedicated", "ENTERPRISE_DB"));

  assert.equal(shared.databaseBindingName, "SHARED_DB");
  assert.equal(enterprise.databaseBindingName, "ENTERPRISE_DB");
  const selected = [];
  const env = {
    HYPERDRIVE_SHARED: { connectionString: "shared-db" },
    HYPERDRIVE_TENANT_1: { connectionString: "enterprise-db" },
  };
  const fakeOpen = async (connectionString, orgId, run) => {
    selected.push({ connectionString, orgId });
    const rows = connectionString === "shared-db" ? ["shared-row"] : ["enterprise-row"];
    return run({ rows });
  };
  assert.deepEqual(await withTenantDatabase(env, shared, async (client) => client.rows, fakeOpen), ["shared-row"]);
  assert.deepEqual(await withTenantDatabase(env, enterprise, async (client) => client.rows, fakeOpen), ["enterprise-row"]);
  assert.deepEqual(selected, [
    { connectionString: "shared-db", orgId: "org-a" },
    { connectionString: "enterprise-db", orgId: "org-a" },
  ]);
  assert.match(source, /tenant\.tier === "shared" \? "SHARED_DB" : "ENTERPRISE_DB"/);
  assert.match(source, /tenant\.databaseBindingName === "SHARED_DB"[\s\S]*env\.HYPERDRIVE_SHARED[\s\S]*env\.HYPERDRIVE_TENANT_1/);
  assert.doesNotMatch(worker, /SHARED_DB|ENTERPRISE_DB|databaseBindingName/,
    "tool handlers must use the tenant router without knowing tier or bindings");
});

test("an enterprise tenant's query cannot select or fall back to the shared database", async () => {
  const enterprise = await resolveTenant({ sub: "user-a", reference_id: "org-a" }, d1("dedicated", "ENTERPRISE_DB"));
  const env = {
    HYPERDRIVE_SHARED: { connectionString: "shared-db" },
    HYPERDRIVE_TENANT_1: { connectionString: "enterprise-db" },
  };
  const selected = [];
  const fakeOpen = async (connectionString, _orgId, run) => {
    selected.push(connectionString);
    const rows = connectionString === "shared-db" ? ["shared-row"] : ["enterprise-only-row"];
    return run({ rows });
  };
  const result = await withTenantDatabase(env, enterprise, async (client) => client.rows, fakeOpen);

  assert.deepEqual(result, ["enterprise-only-row"]);
  assert.deepEqual(selected, ["enterprise-db"], "enterprise queries never open the shared binding");
  assert.match(migration, /tier = 'dedicated' AND database_binding_name = 'ENTERPRISE_DB'/);
});

test("invalid tier and binding combinations fail closed", async () => {
  await assert.rejects(
    resolveTenant({ sub: "user-a", reference_id: "org-a" }, d1("dedicated", "SHARED_DB")),
    /company_tier_invalid/,
  );
});
