import { Client } from "pg";

export type QueryClient = Client;

export async function withTenant<T>(
  connectionString: string,
  organizationId: string,
  run: (client: QueryClient) => Promise<T>,
): Promise<T> {
  return withTenantClient(new Client({ connectionString }), organizationId, run);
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
