CREATE EXTENSION IF NOT EXISTS vector;
--> statement-breakpoint
ALTER TABLE public.products
  ADD COLUMN description text NOT NULL DEFAULT '',
  ADD COLUMN description_embedding vector(1024);
--> statement-breakpoint
UPDATE public.products
SET description = CASE sku
  WHEN 'LAP-14' THEN 'A lightweight 14-inch laptop for everyday work and travel.'
  WHEN 'PHN-PRO' THEN 'A professional smartphone with a high-resolution camera and long battery life.'
  WHEN 'MON-27' THEN 'A 27-inch monitor with a sharp display for office and creative work.'
  WHEN 'DOC-USBC' THEN 'A universal USB-C dock that connects laptops to displays and peripherals.'
  WHEN 'MSE-WL' THEN 'A wireless ergonomic mouse designed for comfortable all-day use.'
  WHEN 'KEY-MECH' THEN 'A quiet mechanical keyboard for comfortable, focused office work.'
  WHEN 'CHR-ERG' THEN 'An adjustable ergonomic office chair with support for long work sessions.'
  WHEN 'HDP-NC' THEN 'A noise-cancelling headset for clear calls and focused listening.'
END
WHERE org_id = 'org_test_sales_demo'
  AND sku IN ('LAP-14', 'PHN-PRO', 'MON-27', 'DOC-USBC', 'MSE-WL', 'KEY-MECH', 'CHR-ERG', 'HDP-NC');
--> statement-breakpoint
CREATE TABLE public.policy_documents (
  org_id text NOT NULL,
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  name text NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT policy_documents_org_id_pk PRIMARY KEY (org_id, id),
  CONSTRAINT policy_documents_org_name_unique UNIQUE (org_id, name)
);
--> statement-breakpoint
CREATE TABLE public.policy_passages (
  org_id text NOT NULL,
  document_id uuid NOT NULL,
  line integer NOT NULL CHECK (line > 0),
  content text NOT NULL CHECK (length(content) > 0),
  embedding vector(1024) NOT NULL,
  CONSTRAINT policy_passages_org_document_line_pk PRIMARY KEY (org_id, document_id, line),
  CONSTRAINT policy_passages_document_org_fk FOREIGN KEY (org_id, document_id)
    REFERENCES public.policy_documents (org_id, id) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE public.policy_documents ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.policy_documents FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation_policy_documents ON public.policy_documents
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
ALTER TABLE public.policy_passages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.policy_passages FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation_policy_passages ON public.policy_passages
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
--> statement-breakpoint
REVOKE ALL PRIVILEGES ON public.policy_documents, public.policy_passages FROM PUBLIC, stockroom_connector;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.policy_documents, public.policy_passages TO stockroom_connector;
--> statement-breakpoint
CREATE INDEX products_description_embedding_hnsw
  ON public.products USING hnsw (description_embedding vector_cosine_ops)
  WHERE description_embedding IS NOT NULL;
--> statement-breakpoint
CREATE INDEX policy_passages_embedding_hnsw
  ON public.policy_passages USING hnsw (embedding vector_cosine_ops);
