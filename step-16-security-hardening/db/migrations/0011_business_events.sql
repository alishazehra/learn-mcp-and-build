CREATE TABLE public.business_events (
  org_id text NOT NULL,
  id uuid NOT NULL,
  name text NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id)
);
--> statement-breakpoint
CREATE INDEX business_events_org_created_idx ON public.business_events (org_id, created_at DESC);
--> statement-breakpoint
ALTER TABLE public.business_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.business_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation_business_events ON public.business_events
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
REVOKE ALL PRIVILEGES ON public.business_events FROM PUBLIC, stockroom_connector;
--> statement-breakpoint
GRANT SELECT, INSERT ON public.business_events TO stockroom_connector;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON public.business_events FROM PUBLIC, stockroom_connector;
