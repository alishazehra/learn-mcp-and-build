import { withTenant, type QueryClient } from "./db/index.ts";
import type { TenantContext, TenantDatabaseBindingName } from "./tenant";

export type TenantDatabaseEnv = Record<TenantDatabaseBindingName, Hyperdrive>;
type TenantRunner = <T>(connectionString: string, orgId: string, run: (client: QueryClient) => Promise<T>) => Promise<T>;

/** The D1 tenant registry chooses the binding; tools only receive a transaction. */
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

  return openTenant(env[tenant.databaseBindingName].connectionString, tenant.orgId, run);
}
