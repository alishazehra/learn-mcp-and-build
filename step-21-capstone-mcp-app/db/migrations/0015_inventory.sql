-- Stockroom Inventory: the capstone's business schema, normalized to 3NF.
-- Every table carries org_id and is protected by forced row-level security.
CREATE TABLE "companies" (
	"org_id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"default_reorder_point" integer DEFAULT 10 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"user_id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"email" text NOT NULL,
	"display_name" text NOT NULL,
	"role" text NOT NULL CHECK ("role" IN ('staff', 'manager')),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "users_org_id_idx" ON "users" USING btree ("org_id");
--> statement-breakpoint
CREATE TABLE "suppliers" (
	"org_id" text NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"email" text,
	"phone" text,
	"payment_terms_days" integer DEFAULT 30 NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "suppliers_org_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "suppliers_org_name_unique" UNIQUE("org_id","name")
);
--> statement-breakpoint
CREATE TABLE "products" (
	"org_id" text NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"sku" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"unit_price" numeric(12, 2) NOT NULL,
	"reorder_point" integer DEFAULT 10 NOT NULL,
	"default_supplier_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "products_org_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "products_org_sku_unique" UNIQUE("org_id","sku"),
	CONSTRAINT "products_supplier_org_fk" FOREIGN KEY ("org_id","default_supplier_id") REFERENCES "public"."suppliers"("org_id","id") ON DELETE set null ON UPDATE no action
);
--> statement-breakpoint
CREATE TABLE "stock_movements" (
	"org_id" text NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid NOT NULL,
	"quantity_delta" integer NOT NULL CHECK ("quantity_delta" <> 0),
	"reason" text NOT NULL CHECK ("reason" IN ('purchase', 'sale', 'adjustment', 'return', 'count')),
	"reference" text,
	"note" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_movements_org_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "stock_movements_product_org_fk" FOREIGN KEY ("org_id","product_id") REFERENCES "public"."products"("org_id","id") ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE INDEX "stock_movements_org_product_idx" ON "stock_movements" USING btree ("org_id","product_id","created_at");
--> statement-breakpoint
CREATE TABLE "purchase_orders" (
	"org_id" text NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"supplier_id" uuid NOT NULL,
	"status" text NOT NULL CHECK ("status" IN ('draft', 'pending_approval', 'approved', 'sent', 'received', 'cancelled', 'rejected')),
	"created_by" text NOT NULL,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"expected_at" timestamp with time zone,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_orders_org_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "purchase_orders_supplier_org_fk" FOREIGN KEY ("org_id","supplier_id") REFERENCES "public"."suppliers"("org_id","id") ON DELETE restrict ON UPDATE no action
);
--> statement-breakpoint
CREATE INDEX "purchase_orders_org_status_idx" ON "purchase_orders" USING btree ("org_id","status");
--> statement-breakpoint
CREATE TABLE "purchase_order_items" (
	"org_id" text NOT NULL,
	"purchase_order_id" uuid NOT NULL,
	"line_number" integer NOT NULL,
	"product_id" uuid NOT NULL,
	"quantity" integer NOT NULL CHECK ("quantity" > 0),
	"unit_cost" numeric(12, 2) NOT NULL,
	CONSTRAINT "purchase_order_items_org_po_line_pk" PRIMARY KEY("org_id","purchase_order_id","line_number"),
	CONSTRAINT "purchase_order_items_order_org_fk" FOREIGN KEY ("org_id","purchase_order_id") REFERENCES "public"."purchase_orders"("org_id","id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "purchase_order_items_product_org_fk" FOREIGN KEY ("org_id","product_id") REFERENCES "public"."products"("org_id","id") ON DELETE restrict ON UPDATE no action
);
--> statement-breakpoint
ALTER TABLE public.companies ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.companies FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.users FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.suppliers FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.products FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.stock_movements FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.purchase_orders ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.purchase_orders FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.purchase_order_items ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.purchase_order_items FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation_companies ON public.companies FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
CREATE POLICY tenant_isolation_users ON public.users FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
CREATE POLICY tenant_isolation_suppliers ON public.suppliers FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
CREATE POLICY tenant_isolation_products ON public.products FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
CREATE POLICY tenant_isolation_stock_movements ON public.stock_movements FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
CREATE POLICY tenant_isolation_purchase_orders ON public.purchase_orders FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
CREATE POLICY tenant_isolation_purchase_order_items ON public.purchase_order_items FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
REVOKE ALL ON TABLE public.companies, public.users, public.suppliers, public.products,
  public.stock_movements, public.purchase_orders, public.purchase_order_items
  FROM PUBLIC, learn_mcp_connector;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.companies, public.users, public.suppliers,
  public.products, public.stock_movements, public.purchase_orders, public.purchase_order_items
  TO learn_mcp_connector;
--> statement-breakpoint
REVOKE TRUNCATE ON TABLE public.companies, public.users, public.suppliers, public.products,
  public.stock_movements, public.purchase_orders, public.purchase_order_items
  FROM PUBLIC, learn_mcp_connector;
