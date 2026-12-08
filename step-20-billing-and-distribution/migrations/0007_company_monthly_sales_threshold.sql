ALTER TABLE company_playbooks
ADD COLUMN monthly_sales_threshold_cents INTEGER NOT NULL DEFAULT 1000000
CHECK (monthly_sales_threshold_cents >= 0);
