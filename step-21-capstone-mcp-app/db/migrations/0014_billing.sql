CREATE TABLE "plans" (
	"code" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"price_cents" integer NOT NULL,
	"tool_calls_limit" integer,
	"reports_limit" integer,
	"user_limit" integer NOT NULL,
	"stripe_price_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "company_subscriptions" (
	"org_id" text PRIMARY KEY NOT NULL,
	"plan_code" text NOT NULL,
	"status" text NOT NULL,
	"stripe_customer_id" text,
	"stripe_subscription_id" text,
	"current_period_end" timestamp with time zone,
	"version" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "company_subscriptions" ADD CONSTRAINT "company_subscriptions_plan_code_plans_code_fk" FOREIGN KEY ("plan_code") REFERENCES "public"."plans"("code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "checkout_sessions" (
	"session_id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"plan_code" text NOT NULL,
	"created_by_user_id" text NOT NULL,
	"checkout_url" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "checkout_sessions" ADD CONSTRAINT "checkout_sessions_plan_code_plans_code_fk" FOREIGN KEY ("plan_code") REFERENCES "public"."plans"("code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "stripe_events" (
	"event_id" text PRIMARY KEY NOT NULL,
	"event_type" text NOT NULL,
	"event_created" bigint NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "checkout_sessions_org_id_idx" ON "checkout_sessions" USING btree ("org_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "company_subscriptions_stripe_subscription_id_idx" ON "company_subscriptions" USING btree ("stripe_subscription_id") WHERE "stripe_subscription_id" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE public.company_subscriptions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.company_subscriptions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.checkout_sessions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.checkout_sessions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation_company_subscriptions ON public.company_subscriptions
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
CREATE POLICY tenant_isolation_checkout_sessions ON public.checkout_sessions
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
-- The Stripe webhook has no signed-in user, so forced RLS would hide the record
-- that maps a Stripe ID to a company. These two functions are the only narrow
-- lookups: SECURITY DEFINER, fixed search_path, and each returns one text value.
CREATE OR REPLACE FUNCTION public.billing_company_for_checkout_session(p_session_id text)
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT org_id FROM public.checkout_sessions WHERE session_id = p_session_id LIMIT 1;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.billing_company_for_subscription(p_subscription_id text)
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT org_id FROM public.company_subscriptions WHERE stripe_subscription_id = p_subscription_id LIMIT 1;
$$;
--> statement-breakpoint
REVOKE ALL ON TABLE public.plans, public.company_subscriptions, public.checkout_sessions, public.stripe_events
  FROM PUBLIC, learn_mcp_connector;
--> statement-breakpoint
GRANT SELECT ON TABLE public.plans TO learn_mcp_connector;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.company_subscriptions TO learn_mcp_connector;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.checkout_sessions TO learn_mcp_connector;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.stripe_events TO learn_mcp_connector;
--> statement-breakpoint
REVOKE TRUNCATE ON TABLE public.plans, public.company_subscriptions, public.checkout_sessions, public.stripe_events
  FROM PUBLIC, learn_mcp_connector;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.billing_company_for_checkout_session(text), public.billing_company_for_subscription(text)
  FROM PUBLIC, learn_mcp_connector;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.billing_company_for_checkout_session(text), public.billing_company_for_subscription(text)
  TO learn_mcp_connector;
--> statement-breakpoint
INSERT INTO public.plans (code, name, price_cents, tool_calls_limit, reports_limit, user_limit)
VALUES
  ('free', 'Free', 0, 100, 5, 1),
  ('pro', 'Pro', 1900, 1000, 50, 5),
  ('team', 'Team', 4900, 5000, NULL, 20);
