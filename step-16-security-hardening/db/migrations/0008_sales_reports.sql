CREATE TABLE public.reports (
  org_id text NOT NULL,
  run_id uuid PRIMARY KEY,
  starter_user_id text NOT NULL,
  approver_user_id text,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'awaiting_approval', 'approval_sent', 'published', 'refused', 'failed')),
  current_step text NOT NULL DEFAULT 'Queued',
  error text,
  report_json jsonb,
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  CONSTRAINT reports_period_order_check CHECK (period_end > period_start)
);
--> statement-breakpoint
CREATE INDEX reports_org_created_idx ON public.reports (org_id, created_at);
--> statement-breakpoint
CREATE INDEX reports_org_status_idx ON public.reports (org_id, status, updated_at);
--> statement-breakpoint
ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.reports FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation_reports ON public.reports
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
REVOKE ALL PRIVILEGES ON TABLE public.reports FROM PUBLIC, stockroom_connector;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.reports TO stockroom_connector;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON TABLE public.reports FROM PUBLIC, stockroom_connector;
