CREATE TABLE public.imports (
  org_id text NOT NULL,
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  user_id text NOT NULL,
  request_id text NOT NULL,
  status text DEFAULT 'queueing' NOT NULL,
  total_rows integer NOT NULL,
  total_batches integer NOT NULL,
  queued_batches integer DEFAULT 0 NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT imports_org_id_pk PRIMARY KEY (org_id, id),
  CONSTRAINT imports_status_check CHECK (status IN ('queueing', 'queued', 'queue_failed', 'processing', 'completed', 'completed_with_errors', 'refused')),
  CONSTRAINT imports_total_rows_positive CHECK (total_rows > 0),
  CONSTRAINT imports_total_batches_positive CHECK (total_batches > 0),
  CONSTRAINT imports_queued_batches_range CHECK (queued_batches >= 0 AND queued_batches <= total_batches)
);
--> statement-breakpoint
CREATE INDEX imports_org_user_created_idx ON public.imports (org_id, user_id, created_at);
--> statement-breakpoint
ALTER TABLE public.imports ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.imports FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation_imports ON public.imports
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
REVOKE ALL PRIVILEGES ON TABLE public.imports FROM PUBLIC, stockroom_connector;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.imports TO stockroom_connector;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON TABLE public.imports FROM PUBLIC, stockroom_connector;
