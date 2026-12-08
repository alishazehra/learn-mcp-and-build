import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createCheckoutSession, supportsUrlElicitation, verifyStripeSignature } from "../src/billing.ts";
import { applySubscription, companyForCheckoutSession, recordCheckoutSession } from "../src/db/billing.ts";

const webhookSecret = "whsec_test_secret_for_signatures";

function signed(body, { timestamp = Math.floor(Date.now() / 1000), secret = webhookSecret } = {}) {
  const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return `t=${timestamp},v1=${signature}`;
}

test("Stripe webhook signatures are checked against the raw body", async () => {
  const body = JSON.stringify({ id: "evt_1", type: "checkout.session.completed", created: 1 });
  assert.equal(await verifyStripeSignature(body, signed(body), webhookSecret), true);
  assert.equal(await verifyStripeSignature(`${body} `, signed(body), webhookSecret), false);
  assert.equal(await verifyStripeSignature(body, signed(body, { secret: "whsec_wrong" }), webhookSecret), false);
  assert.equal(await verifyStripeSignature(body, signed(body, { timestamp: Math.floor(Date.now() / 1000) - 600 }), webhookSecret), false);
  assert.equal(await verifyStripeSignature(body, null, webhookSecret), false);
  assert.equal(await verifyStripeSignature(body, "v1=abc", webhookSecret), false);
});

test("URL-mode elicitation requires an explicit url capability", () => {
  const server = {};
  const withElicitation = (elicitation) => ({ mcpReq: { envelope: { "io.modelcontextprotocol/clientCapabilities": elicitation === undefined ? {} : { elicitation } } } });
  assert.equal(supportsUrlElicitation(server, withElicitation({ url: {} })), true);
  assert.equal(supportsUrlElicitation(server, withElicitation({ form: {} })), false);
  assert.equal(supportsUrlElicitation(server, withElicitation({})), false);
  assert.equal(supportsUrlElicitation(server, withElicitation(undefined)), false);
});

test("Checkout Sessions are created server-side, without metadata", async () => {
  const originalFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async (url, init) => {
    captured = { url: String(url), init };
    return Response.json({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" });
  };
  try {
    const result = await createCheckoutSession(
      { STRIPE_SECRET_KEY: "sk_test_only_for_the_mock" },
      { priceId: "price_pro", successUrl: "https://server.example/mcp?ok", cancelUrl: "https://server.example/mcp?no" },
    );
    assert.deepEqual(result, { id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" });
    assert.equal(captured.url, "https://api.stripe.com/v1/checkout/sessions");
    const body = new URLSearchParams(captured.init.body);
    assert.equal(body.get("mode"), "subscription");
    assert.equal(body.get("line_items[0][price]"), "price_pro");
    assert.equal(body.get("success_url"), "https://server.example/mcp?ok");
    assert.equal([...body.keys()].some((key) => key.includes("metadata")), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("the checkout session is recorded against the verified company", async () => {
  const calls = [];
  const client = { async query(sql, values) { calls.push({ sql, values }); return { rows: [] }; } };
  await recordCheckoutSession(client, {
    sessionId: "cs_test_1", orgId: "org-a", planCode: "pro", userId: "user-a", checkoutUrl: "https://checkout.stripe.com/c/pay/cs_test_1",
  });
  assert.match(calls[0].sql, /INSERT INTO checkout_sessions/);
  assert.deepEqual(calls[0].values.slice(0, 4), ["cs_test_1", "org-a", "pro", "user-a"]);
});

test("an older Stripe event cannot undo a newer plan change", async () => {
  const calls = [];
  const applied = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      return { rows: applied.length ? [{ org_id: "org-a" }] : [] };
    },
  };
  assert.equal(await applySubscription(client, {
    orgId: "org-a", planCode: "pro", status: "active", stripeCustomerId: "cus_1",
    stripeSubscriptionId: "sub_1", currentPeriodEnd: null, version: 100,
  }), false);
  assert.match(calls[0].sql, /WHERE company_subscriptions\.version < EXCLUDED\.version/);
  assert.equal(calls[0].values[6], 100);

  applied.push("org-a");
  assert.equal(await applySubscription(client, {
    orgId: "org-a", planCode: "pro", status: "active", stripeCustomerId: "cus_1",
    stripeSubscriptionId: "sub_1", currentPeriodEnd: null, version: 101,
  }), true);
});

test("the webhook resolves the company only through the stored record and sets the tenant", async () => {
  const source = readFileSync(new URL("../src/billing.ts", import.meta.url), "utf8");
  assert.match(source, /companyForCheckoutSession\(client, sessionId\)/);
  assert.match(source, /companyForSubscription\(client, subscriptionId\)/);
  assert.match(source, /withTenantDatabase\(env, tenant/);
  assert.match(source, /stripeEventExists\(client, event\.id\)/);
  assert.match(source, /recordStripeEvent\(client/);
  assert.doesNotMatch(source, /\.metadata/);

  const calls = [];
  const client = { async query(sql, values) { calls.push({ sql, values }); return { rows: [{ orgId: "org-a" }] }; } };
  assert.equal(await companyForCheckoutSession(client, "cs_test_1"), "org-a");
  assert.equal(calls[0].sql, 'SELECT billing_company_for_checkout_session($1) AS "orgId"');
  assert.deepEqual(calls[0].values, ["cs_test_1"]);
});
