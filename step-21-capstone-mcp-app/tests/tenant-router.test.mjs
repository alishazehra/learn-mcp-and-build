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

test("the D1-selected tenant opens the direct Neon connection with the verified org", async () => {
  const shared = await resolveTenant({ sub: "user-a", reference_id: "org-a" }, d1("shared", "SHARED_DB"));
  const enterprise = await resolveTenant({ sub: "user-a", reference_id: "org-a" }, d1("dedicated", "ENTERPRISE_DB"));
  assert.equal(shared.databaseBindingName, "SHARED_DB");
  assert.equal(enterprise.databaseBindingName, "ENTERPRISE_DB");

  const selected = [];
  const env = { DATABASE_URL: "postgresql://direct-neon" };
  const fakeOpen = async (connectionString, orgId, run) => {
    selected.push({ connectionString, orgId });
    return run({ rows: ["row"] });
  };
  assert.deepEqual(await withTenantDatabase(env, shared, async (client) => client.rows, fakeOpen), ["row"]);
  assert.deepEqual(await withTenantDatabase(env, enterprise, async (client) => client.rows, fakeOpen), ["row"]);
  assert.deepEqual(selected, [
    { connectionString: "postgresql://direct-neon", orgId: "org-a" },
    { connectionString: "postgresql://direct-neon", orgId: "org-a" },
  ]);

  assert.match(source, /env\.DATABASE_URL/);
  assert.doesNotMatch(source, /HYPERDRIVE|Hyperdrive/);
  assert.doesNotMatch(worker, /SHARED_DB|ENTERPRISE_DB|databaseBindingName/,
    "tool handlers must use the tenant router without knowing tier or bindings");
});

test("a registry tier that disagrees with its binding fails closed before any query", async () => {
  // resolveTenant already rejects this combination; the router must also
  // refuse a hand-built context, so a bad registry row can never reach SQL.
  const tenant = { orgId: "org-a", userId: "user-a", role: "member", tier: "shared", databaseBindingName: "ENTERPRISE_DB" };
  let opened = 0;
  await assert.rejects(
    withTenantDatabase({ DATABASE_URL: "postgresql://direct-neon" }, tenant, async () => "never", async () => {
      opened += 1;
      return "never";
    }),
    /Tenant tier and database binding do not match/,
  );
  assert.equal(opened, 0);
  assert.match(migration, /tier = 'dedicated' AND database_binding_name = 'ENTERPRISE_DB'/);
});

test("a missing DATABASE_URL fails closed", async () => {
  const tenant = await resolveTenant({ sub: "user-a", reference_id: "org-a" }, d1("shared", "SHARED_DB"));
  await assert.rejects(
    withTenantDatabase({ DATABASE_URL: "" }, tenant, async () => "never"),
    /database connection is not configured/,
  );
});

test("invalid tier and binding combinations fail closed", async () => {
  await assert.rejects(
    resolveTenant({ sub: "user-a", reference_id: "org-a" }, d1("dedicated", "SHARED_DB")),
    /company_tier_invalid/,
  );
});
