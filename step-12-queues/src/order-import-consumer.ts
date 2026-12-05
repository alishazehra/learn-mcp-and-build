import type { Env } from "./env";
import { hasTenantRole, resolveTenant, TenantResolutionError, type TenantContext, type TenantEnvelope, type TenantDatabaseBindingName } from "./tenant";
import { withTenantDatabase, type TenantDatabaseEnv } from "./tenant-router";
import { finalizeImport, isUuid, markImportRows, PermanentImportError, processImportRow } from "./db/order-import-consumer";
import type { OrderImportBatchMessage, OrderImportRow } from "./order-imports";

const MAIN_QUEUE = "learn-mcp-step-12-order-imports";
const DLQ_REASON = "Batch exceeded its retry limit and was moved to the dead-letter queue.";
type QueueEnv = Env & TenantDatabaseEnv;

export async function consumeOrderImportBatch(batch: MessageBatch<OrderImportBatchMessage>, env: QueueEnv): Promise<void> {
  const deadLetter = batch.queue.endsWith("-dlq");
  for (const message of batch.messages) {
    const parsed = parseMessage(message.body);
    if (!parsed) {
      message.ack();
      continue;
    }
    try {
      const route = await getTenantRoute(env, parsed.tenant);
      const tenant = await currentImportAuthority(env, parsed.tenant);
      if (!tenant) {
        await withTenantDatabase(env, route, async (client) => {
          await markImportRows(client, route, parsed.importId, parsed.rows, "refused", "Import refused because its owner is no longer a company admin.");
          await finalizeImport(client, route.orgId, parsed.importId);
        });
        message.ack();
        continue;
      }

      for (const row of parsed.rows) {
        // Recheck membership immediately before each order write; queue messages may outlive the login.
        const authority = await currentImportAuthority(env, parsed.tenant);
        if (!authority) {
          await withTenantDatabase(env, route, async (client) => {
            await markImportRows(client, route, parsed.importId, parsed.rows, "refused", "Import refused because its owner is no longer a company admin.");
            await finalizeImport(client, route.orgId, parsed.importId);
          });
          break;
        }
        await withTenantDatabase(env, authority, async (client) => {
          if (deadLetter) {
            await markImportRows(client, authority, parsed.importId, [row], "failed", DLQ_REASON);
          } else {
            await processImportRow(client, authority, parsed.importId, row);
          }
          await finalizeImport(client, authority.orgId, parsed.importId);
        });
      }
      message.ack();
    } catch (error) {
      if (error instanceof PermanentImportError || error instanceof TenantResolutionError) {
        // Bad ownership or an unrouteable tenant is not fixed by redelivery.
        message.ack();
      } else {
        message.retry({ delaySeconds: retryDelay(message.attempts) });
      }
    }
  }
}

async function currentImportAuthority(env: QueueEnv, envelope: TenantEnvelope): Promise<TenantContext | undefined> {
  try {
    const tenant = await resolveTenant(
      { sub: envelope.userId, reference_id: envelope.orgId },
      env.AUTH_DB,
    );
    return tenant.orgId === envelope.orgId && tenant.userId === envelope.userId && hasTenantRole(tenant, "admin")
      ? tenant
      : undefined;
  } catch (error) {
    if (error instanceof TenantResolutionError) return undefined;
    throw error;
  }
}

// Even after membership removal, retain the registered tenant's DB route only to record refusal.
async function getTenantRoute(env: QueueEnv, envelope: TenantEnvelope): Promise<TenantContext> {
  const query = `SELECT organization.name AS orgName, tenants.tier AS tier,
                        tenants.database_binding_name AS databaseBindingName
                 FROM organization JOIN tenants ON tenants.org_id = organization.id
                 WHERE organization.id = ?1 LIMIT 1`;
  const row = await env.AUTH_DB.prepare(query).bind(envelope.orgId)
    .first<{ orgName: string; tier: string; databaseBindingName: string }>();
  if (!row || (row.tier !== "shared" && row.tier !== "dedicated") ||
      (row.tier === "shared" && row.databaseBindingName !== "SHARED_DB") ||
      (row.tier === "dedicated" && row.databaseBindingName !== "ENTERPRISE_DB")) {
    throw new TenantResolutionError("company_tier_invalid");
  }
  return {
    orgId: envelope.orgId,
    orgName: row.orgName,
    userId: envelope.userId,
    role: "member",
    tier: row.tier,
    plan: row.tier === "dedicated" ? "enterprise" : "shared",
    databaseMode: row.tier,
    databaseBindingName: row.databaseBindingName as TenantDatabaseBindingName,
  };
}

function parseMessage(value: unknown): OrderImportBatchMessage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const message = value as Partial<OrderImportBatchMessage>;
  const tenant = message.tenant;
  if (message.version !== 1 || !isUuid(message.importId ?? "") ||
      !Number.isSafeInteger(message.batchNumber) || !Array.isArray(message.rows) || message.rows.length > 50 ||
      !tenant || typeof tenant.orgId !== "string" || !tenant.orgId ||
      typeof tenant.userId !== "string" || !tenant.userId ||
      typeof tenant.requestId !== "string" || !tenant.requestId) return undefined;
  const rows = message.rows as OrderImportRow[];
  if (rows.some((row) => !row || !Number.isSafeInteger(row.rowNumber) || row.rowNumber < 1 ||
      typeof row.customerId !== "string" || typeof row.productId !== "string" || typeof row.quantity !== "string")) return undefined;
  return message as OrderImportBatchMessage;
}

function retryDelay(attempts: number): number {
  return Math.min(60, 2 ** Math.max(0, attempts - 1));
}

export const orderImportQueueName = MAIN_QUEUE;
