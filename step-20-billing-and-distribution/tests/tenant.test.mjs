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
    switchCompany: { org_id_or_name: "Stockroom" },
    list_customers: {},
    listCustomers: {},
    list_products: {},
    listProducts: {},
    list_orders: {},
    listOrders: {},
    create_customer: { name: "Customer", email: "customer@example.test", city: "Lahore" },
    create_product: { name: "Product", sku: "SKU-1", description: "A product description", unitPrice: 1.25 },
    find_products: { query: "cold storage" },
    search_sales_policy: { query: "return policy" },
    add_policy_document: { name: "Returns policy", content: "Items may be returned within 30 days." },
    get_sales_summary: { groupBy: "month" },
    get_sales_overview: {},
    get_my_plan: {},
    upgrade_plan: { plan: "pro" },
    create_order: {
      customerId: "00000000-0000-4000-8000-000000000001",
      items: [{ productId: "00000000-0000-4000-8000-000000000002", quantity: 1 }],
    },
    bulk_import_orders: { csv: "customer_id,product_id,quantity\n00000000-0000-4000-8000-000000000001,00000000-0000-4000-8000-000000000002,1" },
    get_import_status: { importId: "00000000-0000-4000-8000-000000000003" },
    add_to_draft: { productId: "00000000-0000-4000-8000-000000000002", quantity: 1 },
    view_draft: {},
    clear_draft: {},
    submit_draft: { customerId: "00000000-0000-4000-8000-000000000001" },
    get_order: { id: "00000000-0000-4000-8000-000000000003" },
    get_schema: {},
    start_sales_report: {},
    generate_sales_report: { periodMonths: 12 },
    get_report_status: { runId: "00000000-0000-4000-8000-000000000004" },
    approve_report: { runId: "00000000-0000-4000-8000-000000000005" },
    list_company_members: {},
    get_company_playbook: {},
    update_company_playbook: { sales_targets: "Grow repeat orders." },
    list_recent_events: { limit: 10 },
    get_sales_threshold: {},
    show_event_report: { event_id: "00000000-0000-4000-8000-000000000006" },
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
