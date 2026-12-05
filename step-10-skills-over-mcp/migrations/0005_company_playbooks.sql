CREATE TABLE company_playbooks (
  org_id TEXT PRIMARY KEY REFERENCES organization(id) ON DELETE CASCADE,
  sales_targets TEXT NOT NULL DEFAULT '',
  product_terms TEXT NOT NULL DEFAULT '',
  signoff_steps TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsecond') * 1000 AS INTEGER))
);

INSERT INTO company_playbooks (org_id)
SELECT id FROM organization;
