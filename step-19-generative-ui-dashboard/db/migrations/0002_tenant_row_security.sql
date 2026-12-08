ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.customers FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.products FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.orders FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.order_items FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation_customers ON public.customers
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
CREATE POLICY tenant_isolation_products ON public.products
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
CREATE POLICY tenant_isolation_orders ON public.orders
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
CREATE POLICY tenant_isolation_order_items ON public.order_items
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM PUBLIC, learn_mcp_connector;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.customers, public.products, public.orders, public.order_items
  TO learn_mcp_connector;
--> statement-breakpoint
REVOKE TRUNCATE ON TABLE public.customers, public.products, public.orders, public.order_items
  FROM PUBLIC, learn_mcp_connector;
--> statement-breakpoint
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, learn_mcp_connector;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, learn_mcp_connector;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, learn_mcp_connector;
