import { Client } from "@neondatabase/serverless";

export type QueryClient = Client;

export async function withTenant<T>(
  connectionString: string,
  organizationId: string,
  run: (client: QueryClient) => Promise<T>,
): Promise<T> {
  return withTenantClient(new Client({ connectionString }), organizationId, run);
}

/**
 * A connection with no tenant set, for the two narrow billing lookups a Stripe
 * webhook needs before it knows which company to act for. Never run business
 * queries here: RLS has no tenant and returns nothing.
 */
export async function withoutTenant<T>(
  connectionString: string,
  run: (client: QueryClient) => Promise<T>,
): Promise<T> {
  const client = new Client({ connectionString });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

export async function withTenantClient<T>(
  client: QueryClient,
  organizationId: string,
  run: (client: QueryClient) => Promise<T>,
): Promise<T> {
  await client.connect();

  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [organizationId]);
    const result = await run(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}
