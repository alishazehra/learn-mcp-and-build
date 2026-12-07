export type CompanyPlaybook = Readonly<{
  salesTargets: string;
  productTerms: string;
  signoffSteps: string;
  monthlySalesThreshold: number;
  updatedAt: number | null;
}>;

type PlaybookDatabase = {
  prepare(query: string): {
    bind(...values: (string | number | null)[]): {
      first<T>(): Promise<T | null>;
      run(): Promise<unknown>;
    };
  };
};

const EMPTY_PLAYBOOK: CompanyPlaybook = {
  salesTargets: "",
  productTerms: "",
  signoffSteps: "",
  monthlySalesThreshold: 10_000,
  updatedAt: null,
};

export async function readCompanyPlaybook(db: PlaybookDatabase, orgId: string): Promise<CompanyPlaybook> {
  const row = await db.prepare(
    `SELECT sales_targets AS salesTargets, product_terms AS productTerms,
            signoff_steps AS signoffSteps,
            monthly_sales_threshold_cents / 100.0 AS monthlySalesThreshold,
            updated_at AS updatedAt
     FROM company_playbooks WHERE org_id = ?1 LIMIT 1`,
  ).bind(orgId).first<CompanyPlaybook>();
  return row ?? EMPTY_PLAYBOOK;
}

export async function updateCompanyPlaybook(
  db: PlaybookDatabase,
  orgId: string,
  fields: Partial<Pick<CompanyPlaybook, "salesTargets" | "productTerms" | "signoffSteps" | "monthlySalesThreshold">>,
): Promise<CompanyPlaybook> {
  await db.prepare(
    `INSERT INTO company_playbooks (org_id, sales_targets, product_terms, signoff_steps, monthly_sales_threshold_cents)
     VALUES (?1, COALESCE(?2, ''), COALESCE(?3, ''), COALESCE(?4, ''), COALESCE(?5, 1000000))
     ON CONFLICT(org_id) DO UPDATE SET
       sales_targets = COALESCE(?2, company_playbooks.sales_targets),
       product_terms = COALESCE(?3, company_playbooks.product_terms),
       signoff_steps = COALESCE(?4, company_playbooks.signoff_steps),
       monthly_sales_threshold_cents = COALESCE(?5, company_playbooks.monthly_sales_threshold_cents),
       updated_at = CAST(unixepoch('subsecond') * 1000 AS INTEGER)`,
  ).bind(
    orgId,
    fields.salesTargets ?? null,
    fields.productTerms ?? null,
    fields.signoffSteps ?? null,
    fields.monthlySalesThreshold === undefined ? null : Math.round(fields.monthlySalesThreshold * 100),
  ).run();
  return readCompanyPlaybook(db, orgId);
}
