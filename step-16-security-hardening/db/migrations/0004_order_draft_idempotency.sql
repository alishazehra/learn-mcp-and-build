ALTER TABLE orders ADD COLUMN draft_id uuid;
--> statement-breakpoint
CREATE UNIQUE INDEX orders_org_draft_id_unique ON orders (org_id, draft_id) WHERE draft_id IS NOT NULL;
