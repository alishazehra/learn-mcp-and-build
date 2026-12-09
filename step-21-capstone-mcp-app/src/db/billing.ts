import type { QueryClient } from "./index";

export type PlanRow = {
  code: string;
  name: string;
  priceCents: number;
  toolCallsLimit: number | null;
  reportsLimit: number | null;
  userLimit: number;
  stripePriceId: string | null;
};

export type SubscriptionRow = {
  orgId: string;
  planCode: string;
  status: string;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  currentPeriodEnd: string | Date | null;
  version: number | string;
};

export type CheckoutSessionRow = {
  sessionId: string;
  orgId: string;
  planCode: string;
  checkoutUrl: string;
  status: string;
};

const planColumns = `code, name, price_cents AS "priceCents",
  tool_calls_limit AS "toolCallsLimit", reports_limit AS "reportsLimit",
  user_limit AS "userLimit", stripe_price_id AS "stripePriceId"`;

export async function listPlans(client: QueryClient): Promise<PlanRow[]> {
  const result = await client.query<PlanRow>(`SELECT ${planColumns} FROM plans ORDER BY price_cents, code`);
  return result.rows;
}

export async function getPlan(client: QueryClient, code: string): Promise<PlanRow | undefined> {
  const result = await client.query<PlanRow>(`SELECT ${planColumns} FROM plans WHERE code = $1 LIMIT 1`, [code]);
  return result.rows[0];
}

export async function getPlanByPriceId(client: QueryClient, priceId: string): Promise<PlanRow | undefined> {
  const result = await client.query<PlanRow>(`SELECT ${planColumns} FROM plans WHERE stripe_price_id = $1 LIMIT 1`, [priceId]);
  return result.rows[0];
}

export async function getSubscription(client: QueryClient, orgId: string): Promise<SubscriptionRow | undefined> {  const result = await client.query<SubscriptionRow>(
    `SELECT org_id AS "orgId", plan_code AS "planCode", status,
            stripe_customer_id AS "stripeCustomerId", stripe_subscription_id AS "stripeSubscriptionId",
            current_period_end AS "currentPeriodEnd", version
     FROM company_subscriptions WHERE org_id = $1 LIMIT 1`,
    [orgId],
  );
  return result.rows[0];
}

/** The company's effective plan: its subscription's plan, or Free. */
export async function getCompanyPlan(client: QueryClient, orgId: string): Promise<PlanRow | undefined> {
  const result = await client.query<PlanRow>(
    `SELECT ${planColumns} FROM plans
     WHERE code = COALESCE((SELECT plan_code FROM company_subscriptions WHERE org_id = $1), 'free')
     LIMIT 1`,
    [orgId],
  );
  return result.rows[0];
}

export async function recordCheckoutSession(
  client: QueryClient,
  input: { sessionId: string; orgId: string; planCode: string; userId: string; checkoutUrl: string },
): Promise<void> {
  await client.query(
    `INSERT INTO checkout_sessions (session_id, org_id, plan_code, created_by_user_id, checkout_url)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (session_id) DO UPDATE SET checkout_url = EXCLUDED.checkout_url`,
    [input.sessionId, input.orgId, input.planCode, input.userId, input.checkoutUrl],
  );
}

export async function latestOpenCheckoutSession(
  client: QueryClient,
  orgId: string,
  planCode: string,
): Promise<CheckoutSessionRow | undefined> {
  const result = await client.query<CheckoutSessionRow>(
    `SELECT session_id AS "sessionId", org_id AS "orgId", plan_code AS "planCode",
            checkout_url AS "checkoutUrl", status
     FROM checkout_sessions
     WHERE org_id = $1 AND plan_code = $2 AND status = 'open'
     ORDER BY created_at DESC LIMIT 1`,
    [orgId, planCode],
  );
  return result.rows[0];
}

export async function getCheckoutSession(
  client: QueryClient,
  orgId: string,
  sessionId: string,
): Promise<CheckoutSessionRow | undefined> {
  const result = await client.query<CheckoutSessionRow>(
    `SELECT session_id AS "sessionId", org_id AS "orgId", plan_code AS "planCode",
            checkout_url AS "checkoutUrl", status
     FROM checkout_sessions WHERE org_id = $1 AND session_id = $2 LIMIT 1`,
    [orgId, sessionId],
  );
  return result.rows[0];
}

export async function completeCheckoutSession(client: QueryClient, orgId: string, sessionId: string): Promise<void> {
  await client.query(
    `UPDATE checkout_sessions SET status = 'completed', completed_at = now()
     WHERE org_id = $1 AND session_id = $2`,
    [orgId, sessionId],
  );
}

/** Applies a plan change only if the event is newer than the one already applied. */
export async function applySubscription(
  client: QueryClient,
  input: {
    orgId: string;
    planCode: string;
    status: string;
    stripeCustomerId: string | null;
    stripeSubscriptionId: string | null;
    currentPeriodEnd: string | null;
    version: number;
  },
): Promise<boolean> {
  const result = await client.query(
    `INSERT INTO company_subscriptions
       (org_id, plan_code, status, stripe_customer_id, stripe_subscription_id, current_period_end, version)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (org_id) DO UPDATE SET
       plan_code = EXCLUDED.plan_code,
       status = EXCLUDED.status,
       stripe_customer_id = COALESCE(EXCLUDED.stripe_customer_id, company_subscriptions.stripe_customer_id),
       stripe_subscription_id = COALESCE(EXCLUDED.stripe_subscription_id, company_subscriptions.stripe_subscription_id),
       current_period_end = COALESCE(EXCLUDED.current_period_end, company_subscriptions.current_period_end),
       version = EXCLUDED.version,
       updated_at = now()
     WHERE company_subscriptions.version < EXCLUDED.version
     RETURNING org_id`,
    [input.orgId, input.planCode, input.status, input.stripeCustomerId, input.stripeSubscriptionId, input.currentPeriodEnd, input.version],
  );
  return result.rows.length > 0;
}

/** The only lookup a webhook may use: it returns one company for one Stripe ID. */
export async function companyForCheckoutSession(client: QueryClient, sessionId: string): Promise<string | null> {
  const result = await client.query<{ orgId: string | null }>(
    "SELECT billing_company_for_checkout_session($1) AS \"orgId\"",
    [sessionId],
  );
  return result.rows[0]?.orgId ?? null;
}

export async function companyForSubscription(client: QueryClient, subscriptionId: string): Promise<string | null> {
  const result = await client.query<{ orgId: string | null }>(
    "SELECT billing_company_for_subscription($1) AS \"orgId\"",
    [subscriptionId],
  );
  return result.rows[0]?.orgId ?? null;
}

export async function stripeEventExists(client: QueryClient, eventId: string): Promise<boolean> {
  const result = await client.query("SELECT 1 FROM stripe_events WHERE event_id = $1 LIMIT 1", [eventId]);
  return result.rows.length > 0;
}

export async function recordStripeEvent(
  client: QueryClient,
  input: { eventId: string; eventType: string; eventCreated: number },
): Promise<void> {
  await client.query(
    `INSERT INTO stripe_events (event_id, event_type, event_created) VALUES ($1, $2, $3)
     ON CONFLICT (event_id) DO NOTHING`,
    [input.eventId, input.eventType, input.eventCreated],
  );
}
