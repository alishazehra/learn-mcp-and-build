import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { toolInputSchemas } from "../src/tenant-inputs.ts";
import {
  createTenantEnvelope,
  hasTenantRole,
  resolveTenant,
  tenantKey,
  tenantObjectName,
  TenantResolutionError,
} from "../src/tenant.ts";

const claims = { sub: "user-alisha", reference_id: "org-alisha" };

function membershipDatabase(membership) {
  const calls = [];
  return {
    calls,
    setMembership(nextMembership) {
      membership = nextMembership;
    },
    prepare(sql) {
      return {
        bind(...values) {
          calls.push({ sql, values });
          return {
            async first() {
              if (values[0] === claims.sub && values[1] === claims.reference_id && membership) {
                return {
                  orgName: "Alisha's Company",
                  tier: "shared",
                  databaseBindingName: "SHARED_DB",
                  ...membership,
                };
              }
              return null;
            },
          };
        },
      };
    },
  };
}

test("a removed member's still-valid token is rejected by the current D1 membership check", async () => {
  const db = membershipDatabase({ orgId: claims.reference_id, role: "member" });
  await resolveTenant(claims, db);
  db.setMembership(null);

  await assert.rejects(
    resolveTenant(claims, db),
    (error) => error instanceof TenantResolutionError && error.reason === "company_membership_missing",
  );
  assert.equal(db.calls.length, 2, "membership must be checked again for the same still-valid token");
  assert.deepEqual(db.calls[1].values, [claims.sub, claims.reference_id]);
});

test("a changed browser active company cannot retarget a token's verified company", async () => {
  const calls = [];
  const db = {
    prepare(sql) {
      return { bind(...values) {
        calls.push({ sql, values });
        return { async first() {
          if (values[1] !== "org-a") return null;
          return { orgId: "org-a", orgName: "Company A", role: "member", tier: "shared", databaseBindingName: "SHARED_DB" };
        } };
      } };
    },
  };
  const tenant = await resolveTenant({ sub: "user-a", reference_id: "org-a", sid: "session-a" }, db);
  assert.equal(tenant.orgId, "org-a");
  assert.deepEqual(calls[0].values, ["user-a", "org-a"]);
});

test("an admin demoted to member loses the company admin tool on the next request", async () => {
  const db = membershipDatabase({ orgId: claims.reference_id, role: "admin" });
  const demotedAdminTokenClaims = { ...claims, role: "admin", tier: "dedicated" };
  const beforeDemotion = await resolveTenant(demotedAdminTokenClaims, db);
  assert.equal(hasTenantRole(beforeDemotion, "admin"), true);

  db.setMembership({ orgId: claims.reference_id, role: "member" });
  const tenant = await resolveTenant(demotedAdminTokenClaims, db);

  assert.equal(tenant.role, "member", "the database role overrides stale token role claims");
  assert.equal(tenant.tier, "shared", "untrusted token tier claims cannot select a database tier");
  assert.equal(hasTenantRole(tenant, "admin"), false, "list_company_members uses this current-role gate");
  assert.equal(hasTenantRole(tenant, "member"), true);
  assert.equal(db.calls.length, 2, "membership and role must be read again on the next request");
  assert.match(readFileSync(new URL("../src/index.ts", import.meta.url), "utf8"),
    /if \(!hasTenantRole\(tenant, "admin"\)\)/,
    "list_company_members must use the same current-role gate");
});

test("every MCP tool schema rejects a caller-supplied company or user override", () => {
  const validInputs = {
    getActiveCompany: {},
    listOrganizations: {},
    switchCompany: { org_id_or_name: "Alisha Traders" },
    list_products: {},
    get_stock_level: { productId: "11000000-0000-4000-8000-000000000001" },
    update_stock: { productId: "11000000-0000-4000-8000-000000000001", quantityDelta: -1, reason: "sale" },
    list_suppliers: {},
    create_purchase_order: {
      supplierId: "21000000-0000-4000-8000-000000000001",
      items: [{ productId: "11000000-0000-4000-8000-000000000001", quantity: 2, unitCost: 5 }],
    },
    list_purchase_orders: {},
    open_reorder_form: {},
    get_inventory_dashboard: {},
    update_supplier: { supplierId: "21000000-0000-4000-8000-000000000001", name: "Updated Supplier" },
    approve_purchase_order: { purchaseOrderId: "31000000-0000-4000-8000-000000000001", decision: "approved" },
    start_csv_import: { csv: "supplier_sku,product_name,price,stock_qty\nSKU-1,Product 1,10.00,5" },
    get_import_status: { jobId: "job-1" },
    get_my_plan: {},
    upgrade_plan: { plan: "pro" },
  };

  for (const [name, schema] of Object.entries(toolInputSchemas)) {
    const valid = validInputs[name];
    assert.equal(schema.safeParse(valid).success, true, `${name} fixture should be valid`);
    assert.equal(schema.safeParse({ ...valid, org_id: "org-other-company" }).success, false,
      `${name} must reject org_id`);
    assert.equal(schema.safeParse({ ...valid, user_id: "user-other-person" }).success, false,
      `${name} must reject user_id`);
  }
});

test("tenant keys, object names, and envelopes stay bound to the resolved company and user", async () => {
  const tenant = await resolveTenant(claims, membershipDatabase({ orgId: claims.reference_id, role: "admin" }));

  assert.equal(tenant.tier, "shared");
  assert.equal(tenant.databaseBindingName, "SHARED_DB");
  assert.equal(tenantKey(tenant, "orders", "draft:1"), "org:org-alisha:orders:draft%3A1");
  assert.equal(tenantObjectName(tenant), "org:org-alisha:user:user-alisha");
  assert.deepEqual(createTenantEnvelope(tenant, "request-123"), {
    orgId: "org-alisha",
    userId: "user-alisha",
    requestId: "request-123",
  });
});
