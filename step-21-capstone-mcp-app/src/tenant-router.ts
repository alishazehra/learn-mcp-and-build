import { withTenant, type QueryClient } from "./db/index.ts";
import type { TenantContext } from "./tenant";

export type TenantDatabaseEnv = { DATABASE_URL: string };
type TenantRunner = <T>(connectionString: string, orgId: string, run: (client: QueryClient) => Promise<T>) => Promise<T>;

/**
 * The D1 tenant registry still decides the tenant's tier, and the tier must
 * match the registry before any query. Isolation is enforced by row-level
 * security inside the transaction, not by which database is opened.
 */
export async function withTenantDatabase<T>(
  env: TenantDatabaseEnv,
  tenant: TenantContext,
  run: (client: QueryClient) => Promise<T>,
  openTenant: TenantRunner = withTenant,
): Promise<T> {
  const expectedBinding = tenant.tier === "shared" ? "SHARED_DB" : "ENTERPRISE_DB";
  if (tenant.databaseBindingName !== expectedBinding) {
    throw new Error("Tenant tier and database binding do not match.");
  }
  if (!env.DATABASE_URL) throw new Error("The database connection is not configured.");

  return openTenant(env.DATABASE_URL, tenant.orgId, run);
}
