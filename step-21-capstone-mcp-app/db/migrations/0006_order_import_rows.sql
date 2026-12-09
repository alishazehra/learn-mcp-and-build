ALTER TABLE public.imports ADD COLUMN refused_reason text;
--> statement-breakpoint
CREATE TABLE public.import_rows (
  org_id text NOT NULL,
  import_id uuid NOT NULL,
  row_number integer NOT NULL CHECK (row_number > 0),
  status text DEFAULT 'pending' NOT NULL,
  order_id uuid,
  reason text,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT import_rows_org_import_row_pk PRIMARY KEY (org_id, import_id, row_number),
  CONSTRAINT import_rows_import_org_fk FOREIGN KEY (org_id, import_id)
    REFERENCES public.imports (org_id, id) ON DELETE CASCADE,
  CONSTRAINT import_rows_order_org_fk FOREIGN KEY (org_id, order_id)
    REFERENCES public.orders (org_id, id),
  CONSTRAINT import_rows_status_check CHECK (status IN ('pending', 'completed', 'failed', 'refused'))
);
--> statement-breakpoint
ALTER TABLE public.import_rows ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.import_rows FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation_import_rows ON public.import_rows
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
REVOKE ALL PRIVILEGES ON TABLE public.import_rows FROM PUBLIC, learn_mcp_connector;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.import_rows TO learn_mcp_connector;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON TABLE public.import_rows FROM PUBLIC, learn_mcp_connector;
