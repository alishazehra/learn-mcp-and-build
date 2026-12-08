import { CLIENT_CAPABILITIES_META_KEY, type McpServer, type ServerContext } from "@modelcontextprotocol/server";
import type { Env } from "./env";
import type { QueryClient } from "./db/index.ts";
import { withoutTenant } from "./db/index.ts";
import type { TenantContext } from "./tenant";
import { withTenantDatabase } from "./tenant-router.ts";
import {
  applySubscription,
  companyForCheckoutSession,
  companyForSubscription,
  completeCheckoutSession,
  getCheckoutSession,
  getPlanByPriceId,
  recordStripeEvent,
  stripeEventExists,
} from "./db/billing.ts";

type StripeEvent = {
  id: string;
  type: string;
  created: number;
  data: { object: Record<string, unknown> };
};

const SIGNATURE_TOLERANCE_SECONDS = 300;

function timingSafeEqualHex(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

function parseSignatureHeader(header: string): { timestamp: number; signatures: string[] } | undefined {
  let timestamp: number | undefined;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key === "t") timestamp = Number(value);
    if (key === "v1") signatures.push(value);
  }
  return timestamp !== undefined && Number.isFinite(timestamp) && signatures.length > 0
    ? { timestamp, signatures }
    : undefined;
}

/** Stripe signs `<timestamp>.<raw body>` with HMAC-SHA256 of the webhook secret. */
export async function verifyStripeSignature(
  rawBody: string,
  header: string | null,
  secret: string,
  nowMs = Date.now(),
): Promise<boolean> {
  if (!header || !secret) return false;
  const parsed = parseSignatureHeader(header);
  if (!parsed) return false;
  if (Math.abs(Math.floor(nowMs / 1000) - parsed.timestamp) > SIGNATURE_TOLERANCE_SECONDS) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${parsed.timestamp}.${rawBody}`));
  const expected = [...new Uint8Array(mac)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return parsed.signatures.some((signature) => timingSafeEqualHex(signature, expected));
}

export async function stripeRequest(env: Env, path: string, form: URLSearchParams): Promise<Record<string, unknown>> {
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: form.toString(),
  });
  const payload = await response.json() as Record<string, unknown> & {
    error?: { type?: string; code?: string; param?: string; message?: string };
  };
  if (!response.ok) {
    const stripeError = payload.error ?? {};
    // The Stripe error body holds no key or customer data; log all of it for tail.
    console.error({
      event: "stripe_request_failed",
      path,
      status: response.status,
      type: stripeError.type,
      code: stripeError.code,
      param: stripeError.param,
      message: typeof stripeError.message === "string" ? stripeError.message.slice(0, 300) : undefined,
    });
    const type = stripeError.type ?? String(response.status);
    const code = stripeError.code ? `/${stripeError.code}` : "";
    const param = stripeError.param ? ` (${stripeError.param})` : "";
    throw new Error(`Stripe ${path} failed: ${type}${code}${param}`);
  }
  return payload;
}

/** Creates a subscription Checkout Session. The company is recorded on our side, never in metadata. */
export async function createCheckoutSession(
  env: Env,
  input: { priceId: string; successUrl: string; cancelUrl: string },
): Promise<{ id: string; url: string }> {
  const session = await stripeRequest(env, "checkout/sessions", new URLSearchParams({
    mode: "subscription",
    "line_items[0][price]": input.priceId,
    "line_items[0][quantity]": "1",
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
  }));
  if (typeof session.id !== "string" || typeof session.url !== "string") {
    throw new Error("Stripe returned an incomplete Checkout Session.");
  }
  return { id: session.id, url: session.url };
}

export function supportsUrlElicitation(server: McpServer, context: ServerContext): boolean {  const metadata = (context.mcpReq.envelope ?? context.mcpReq._meta) as Record<string, unknown> | undefined;
  const capabilities = metadata?.[CLIENT_CAPABILITIES_META_KEY] as Record<string, unknown> | undefined;
  const elicitation = capabilities?.elicitation;
  if (!elicitation || typeof elicitation !== "object") return false;
  const modes = elicitation as Record<string, unknown>;
  // A bare declaration is form support (2025 meaning), so URL must be explicit.
  return Object.hasOwn(modes, "url");
}

/** A cancelled or unpaid plan stops queued report work at its next run-time check. */
export function subscriptionAllowsReports(status: string | null | undefined): boolean {
  return status !== "canceled" && status !== "unpaid";
}

async function serviceTenant(env: Env, orgId: string): Promise<TenantContext> {
  const row = await env.AUTH_DB.prepare(
    `SELECT organization.name AS orgName, tenants.tier AS tier,
            tenants.database_binding_name AS databaseBindingName
     FROM tenants JOIN organization ON organization.id = tenants.org_id
     WHERE tenants.org_id = ?1 LIMIT 1`,
  ).bind(orgId).first<{ orgName: string; tier: "shared" | "dedicated"; databaseBindingName: "SHARED_DB" | "ENTERPRISE_DB" }>();
  if (!row ||
      (row.tier !== "shared" && row.tier !== "dedicated") ||
      (row.tier === "shared" && row.databaseBindingName !== "SHARED_DB") ||
      (row.tier === "dedicated" && row.databaseBindingName !== "ENTERPRISE_DB")) {
    throw new Error("The company's database routing is unavailable.");
  }
  return {
    orgId,
    orgName: row.orgName,
    userId: "service:stripe-webhook",
    role: "member",
    tier: row.tier,
    plan: row.tier === "dedicated" ? "enterprise" : "shared",
    databaseMode: row.tier,
    databaseBindingName: row.databaseBindingName,
  };
}

async function findCompany(
  env: Env,
  lookup: (client: QueryClient) => Promise<string | null>,
): Promise<string | undefined> {
  for (const hyperdrive of [env.HYPERDRIVE_SHARED, env.HYPERDRIVE_TENANT_1]) {
    const orgId = await withoutTenant(hyperdrive.connectionString, lookup);
    if (orgId) return orgId;
  }
  return undefined;
}

async function processStripeEvent(env: Env, event: StripeEvent): Promise<void> {
  const object = event.data?.object ?? {};
  const version = event.created;

  if (event.type === "checkout.session.completed") {
    const sessionId = String(object.id ?? "");
    const orgId = await findCompany(env, (client) => companyForCheckoutSession(client, sessionId));
    if (!orgId) throw new Error("No company is recorded for this checkout session.");
    const tenant = await serviceTenant(env, orgId);
    await withTenantDatabase(env, tenant, async (client) => {
      const checkout = await getCheckoutSession(client, orgId, sessionId);
      if (!checkout) throw new Error("The checkout session is not recorded for this company.");
      await applySubscription(client, {
        orgId,
        planCode: checkout.planCode,
        status: "active",
        stripeCustomerId: typeof object.customer === "string" ? object.customer : null,
        stripeSubscriptionId: typeof object.subscription === "string" ? object.subscription : null,
        currentPeriodEnd: null,
        version,
      });
      await completeCheckoutSession(client, orgId, sessionId);
    });
    return;
  }

  if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
    const subscriptionId = String(object.id ?? "");
    const orgId = await findCompany(env, (client) => companyForSubscription(client, subscriptionId));
    if (!orgId) throw new Error("No company is recorded for this subscription.");
    const tenant = await serviceTenant(env, orgId);
    const periodEnd = typeof object.current_period_end === "number"
      ? new Date(object.current_period_end * 1000).toISOString()
      : null;
    const customerId = typeof object.customer === "string" ? object.customer : null;

    await withTenantDatabase(env, tenant, async (client) => {
      if (event.type === "customer.subscription.deleted") {
        await applySubscription(client, {
          orgId, planCode: "free", status: "canceled",
          stripeCustomerId: customerId, stripeSubscriptionId: subscriptionId,
          currentPeriodEnd: periodEnd, version,
        });
        return;
      }
      const items = object.items as { data?: Array<{ price?: { id?: string } }> } | undefined;
      const priceId = items?.data?.[0]?.price?.id;
      const plan = typeof priceId === "string" ? await getPlanByPriceId(client, priceId) : undefined;
      if (!plan) return;
      await applySubscription(client, {
        orgId, planCode: plan.code,
        status: typeof object.status === "string" ? object.status : "active",
        stripeCustomerId: customerId, stripeSubscriptionId: subscriptionId,
        currentPeriodEnd: periodEnd, version,
      });
    });
  }
}

/**
 * POST /stripe/webhook. The signature is checked against the raw body first.
 * The company is found only from the checkout/subscription record we stored,
 * then the Step 6 tenant helper sets the tenant before the plan changes.
 */
export async function handleStripeWebhook(request: Request, env: Env): Promise<Response> {
  const rawBody = await request.text();
  if (!await verifyStripeSignature(rawBody, request.headers.get("stripe-signature"), env.STRIPE_WEBHOOK_SECRET)) {
    return Response.json({ error: "Invalid Stripe signature." }, { status: 400 });
  }
  let event: StripeEvent;
  try {
    event = JSON.parse(rawBody) as StripeEvent;
  } catch {
    return Response.json({ error: "Invalid Stripe payload." }, { status: 400 });
  }
  if (typeof event?.id !== "string" || typeof event?.type !== "string" || typeof event?.created !== "number") {
    return Response.json({ error: "Invalid Stripe event." }, { status: 400 });
  }

  const alreadySeen = await withoutTenant(env.HYPERDRIVE_SHARED.connectionString, (client) => stripeEventExists(client, event.id));
  if (alreadySeen) return Response.json({ received: true, duplicate: true });

  try {
    await processStripeEvent(env, event);
  } catch {
    // No payload or IDs in the log; Stripe retries on a 5xx.
    console.error({ event: "stripe_webhook_failed", eventType: event.type.slice(0, 64) });
    return Response.json({ error: "Event processing failed." }, { status: 500 });
  }

  await withoutTenant(env.HYPERDRIVE_SHARED.connectionString, (client) =>
    recordStripeEvent(client, { eventId: event.id, eventType: event.type.slice(0, 80), eventCreated: event.created }));
  return Response.json({ received: true });
}
