ALTER TABLE public.business_events
  ADD COLUMN user_id text,
  ADD COLUMN request_id text,
  ADD COLUMN published_at timestamptz,
  ADD COLUMN handled_at timestamptz,
  ADD COLUMN delivery_error text;
--> statement-breakpoint
CREATE INDEX business_events_outbox_pending_idx
  ON public.business_events (org_id, created_at)
  WHERE published_at IS NULL;
--> statement-breakpoint
CREATE TABLE public.event_deliveries (
  org_id text NOT NULL,
  event_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('processing', 'done', 'refused', 'failed')),
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  error text,
  CONSTRAINT event_deliveries_org_event_pk PRIMARY KEY (org_id, event_id),
  CONSTRAINT event_deliveries_event_fk
    FOREIGN KEY (org_id, event_id) REFERENCES public.business_events (org_id, id) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE public.event_deliveries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.event_deliveries FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation_event_deliveries ON public.event_deliveries
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
REVOKE ALL PRIVILEGES ON public.event_deliveries FROM PUBLIC, stockroom_connector;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON public.event_deliveries TO stockroom_connector;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON public.event_deliveries FROM PUBLIC, stockroom_connector;
--> statement-breakpoint
GRANT UPDATE ON public.business_events TO stockroom_connector;
