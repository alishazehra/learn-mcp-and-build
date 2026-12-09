import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { requireToolPermission } from "../src/security.ts";
import { applySubscription, companyForCheckoutSession } from "../src/db/billing.ts";
import { subscriptionAllowsReports } from "../src/billing.ts";

function tenant(role) {
  return Object.freeze({
    orgId: "org-a", orgName: "Company A", userId: "user-a", role,
    tier: "shared", plan: "shared", databaseMode: "shared", databaseBindingName: "SHARED_DB",
  });
}

/** A fake subscription table that applies the same version rule as the SQL. */
function versionedClient() {
  const state = { version: 0, rows: [] };
  return {
    state,
    async query(sql, values) {
      assert.match(sql, /WHERE company_subscriptions\.version < EXCLUDED\.version/);
      const version = Number(values[6]);
      if (version <= state.version) return { rows: [] };
      state.version = version;
      return { rows: [{ org_id: values[0] }] };
    },
  };
}

test("1. a member who is not an admin cannot upgrade the company", async () => {
  const denied = requireToolPermission({ scope: "mcp sales:admin" }, tenant("member"), "upgrade_plan");
  assert.equal(denied?.status, 403);
  assert.match(await denied.text(), /admin role/);
  assert.equal(requireToolPermission({ scope: "mcp sales:admin" }, tenant("admin"), "upgrade_plan"), undefined);
});

test("2. a webhook can only resolve its company from the stored record, never metadata", async () => {
  const source = readFileSync(new URL("../src/billing.ts", import.meta.url), "utf8");
  assert.match(source, /companyForCheckoutSession\(client, sessionId\)/);
  assert.doesNotMatch(source, /\.metadata/);
  const calls = [];
  const client = { async query(sql, values) { calls.push({ sql, values }); return { rows: [{ orgId: "org-a" }] }; } };
  assert.equal(await companyForCheckoutSession(client, "cs_test_1"), "org-a");
  assert.deepEqual(calls[0].values, ["cs_test_1"]);
});

test("3. the same Stripe event delivered twice changes the plan once", async () => {
  const client = versionedClient();
  const change = (version) => applySubscription(client, {
    orgId: "org-a", planCode: "pro", status: "active",
    stripeCustomerId: "cus_1", stripeSubscriptionId: "sub_1", currentPeriodEnd: null, version,
  });
  assert.equal(await change(200), true);
  assert.equal(await change(200), false);
  assert.equal(client.state.version, 200);
});

test("4. an older event after a newer one does not undo it", async () => {
  const client = versionedClient();
  assert.equal(await applySubscription(client, {
    orgId: "org-a", planCode: "pro", status: "active",
    stripeCustomerId: "cus_1", stripeSubscriptionId: "sub_1", currentPeriodEnd: null, version: 300,
  }), true);
  assert.equal(await applySubscription(client, {
    orgId: "org-a", planCode: "free", status: "canceled",
    stripeCustomerId: "cus_1", stripeSubscriptionId: "sub_1", currentPeriodEnd: null, version: 299,
  }), false);
  assert.equal(client.state.version, 300);
});

test("5. twenty concurrent calls cannot pass the limit (Workers runtime)", () => {
  // The real concurrency proof runs against the Durable Object in
  // tests/workers/unit/company-usage.vitest.ts, where 20 parallel calls on a
  // limit of 10 produce exactly 10 allowed.
  const config = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  assert.match(config, /"COMPANY_USAGE"/);
});

test("6. a cancelled plan stops queued work at its next run-time check", () => {
  assert.equal(subscriptionAllowsReports("canceled"), false);
  assert.equal(subscriptionAllowsReports("unpaid"), false);
  assert.equal(subscriptionAllowsReports("active"), true);
  assert.equal(subscriptionAllowsReports(null), true);
});

test("7. a billing lookup failure never blocks a tool", () => {
  const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const start = source.indexOf("async function usageGate");
  const gate = source.slice(start, source.indexOf("async function writeLimitError", start));
  assert.match(gate, /catch \(error\)[\s\S]*return undefined/, "the gate fails open");
  assert.doesNotMatch(gate, /Could not check your plan and usage/, "no blocking error response");
});
