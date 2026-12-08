import type { QueryClient } from "./db";
import { withTenantDatabase } from "./tenant-router";
import { resolveTenant, TenantResolutionError, type TenantContext } from "./tenant";
import type { Env } from "./env";
import {
  businessEventMessageSchema,
  processEventOnce,
  type BusinessEventMessage,
  type EventDeliveryResult,
  type EventDeliveryStore,
} from "./event-delivery-core";
import { createSalesReportRequest } from "./db/sales-reports";

type OutboxTenant = Pick<TenantContext, "orgId" | "orgName" | "tier" | "databaseBindingName">;
type OutboxRow = BusinessEventMessage;

function queryOutbox<T>(tenant: OutboxTenant, env: Env, run: (client: QueryClient) => Promise<T>): Promise<T> {
  const serviceTenant: TenantContext = {
    ...tenant,
    userId: "service:event-outbox",
    role: "member",
    plan: tenant.tier === "dedicated" ? "enterprise" : "shared",
    databaseMode: tenant.tier,
  };
  return withTenantDatabase(env, serviceTenant, run);
}

export async function publishTenantOutbox(env: Env, tenant: OutboxTenant, limit = 100): Promise<number> {
  const pending = await queryOutbox(tenant, env, async (client) => {
    const result = await client.query<OutboxRow>(
      `SELECT id AS "eventId", org_id AS "orgId", user_id AS "userId", request_id AS "requestId",
              name, payload
       FROM business_events
       WHERE org_id = $1 AND published_at IS NULL AND user_id IS NOT NULL AND request_id IS NOT NULL
       ORDER BY created_at, id LIMIT $2`,
      [tenant.orgId, limit],
    );
    return result.rows.map((row) => businessEventMessageSchema.parse(row));
  });
  if (pending.length === 0) return 0;

  for (let start = 0; start < pending.length; start += 100) {
    const chunk = pending.slice(start, start + 100);
    await env.BUSINESS_EVENTS.sendBatch(chunk.map((body) => ({ body })));
    const ids = chunk.map((event) => event.eventId);
    await queryOutbox(tenant, env, async (client) => {
      await client.query(
        `UPDATE business_events SET published_at = now()
         WHERE org_id = $1 AND id = ANY($2::uuid[]) AND published_at IS NULL`,
        [tenant.orgId, ids],
      );
    });
  }
  return pending.length;
}

type RegistryRow = {
  orgId: string;
  orgName: string;
  tier: "shared" | "dedicated";
  databaseBindingName: "SHARED_DB" | "ENTERPRISE_DB";
};

async function listOutboxTenants(env: Env): Promise<RegistryRow[]> {
  const result = await env.AUTH_DB.prepare(
    `SELECT tenants.org_id AS orgId, organization.name AS orgName,
            tenants.tier, tenants.database_binding_name AS databaseBindingName
     FROM tenants JOIN organization ON organization.id = tenants.org_id
     ORDER BY tenants.org_id`,
  ).all<RegistryRow>();
  return result.results.filter((row) =>
    (row.tier === "shared" && row.databaseBindingName === "SHARED_DB") ||
    (row.tier === "dedicated" && row.databaseBindingName === "ENTERPRISE_DB"),
  );
}

export async function publishAllPendingOutbox(env: Env): Promise<void> {
  const tenants = await listOutboxTenants(env);
  for (const tenant of tenants) {
    try {
      const count = await publishTenantOutbox(env, tenant);
      if (count > 0) console.info({ event: "business_event_outbox_published", orgId: tenant.orgId, count });
    } catch {
      console.error({ event: "business_event_outbox_publish_failed", orgId: tenant.orgId });
    }
  }
}

async function getServiceTenant(env: Env, orgId: string): Promise<TenantContext | undefined> {
  const row = await env.AUTH_DB.prepare(
    `SELECT organization.name AS orgName, tenants.tier, tenants.database_binding_name AS databaseBindingName
     FROM tenants JOIN organization ON organization.id = tenants.org_id
     WHERE tenants.org_id = ?1 LIMIT 1`,
  ).bind(orgId).first<Omit<RegistryRow, "orgId">>();
  if (!row ||
      (row.tier !== "shared" && row.tier !== "dedicated") ||
      (row.tier === "shared" && row.databaseBindingName !== "SHARED_DB") ||
      (row.tier === "dedicated" && row.databaseBindingName !== "ENTERPRISE_DB")) return undefined;
  return {
    orgId,
    orgName: row.orgName,
    userId: "service:event-outbox",
    role: "member",
    tier: row.tier,
    plan: row.tier === "dedicated" ? "enterprise" : "shared",
    databaseMode: row.tier,
    databaseBindingName: row.databaseBindingName,
  };
}

async function refuseRemovedActor(env: Env, event: BusinessEventMessage, reason: string): Promise<void> {
  const tenant = await getServiceTenant(env, event.orgId);
  if (!tenant) return;
  await withTenantDatabase(env, tenant, async (client) => {
    await client.query(
      `INSERT INTO event_deliveries (org_id, event_id, status, completed_at, error)
       SELECT org_id, id, 'refused', now(), $3 FROM business_events WHERE org_id = $1 AND id = $2
       ON CONFLICT (org_id, event_id) DO UPDATE
         SET status = 'refused', completed_at = now(), error = EXCLUDED.error`,
      [event.orgId, event.eventId, reason.slice(0, 500)],
    );
    await client.query(
      `UPDATE business_events SET handled_at = now(), delivery_error = $3
       WHERE org_id = $1 AND id = $2`,
      [event.orgId, event.eventId, reason.slice(0, 500)],
    );
  });
}

async function loadAuthoritativeEvent(tenant: TenantContext, env: Env, message: BusinessEventMessage): Promise<BusinessEventMessage | undefined> {
  return withTenantDatabase(env, tenant, async (client) => {
    const row = await client.query<BusinessEventMessage>(
      `SELECT id AS "eventId", org_id AS "orgId", user_id AS "userId", request_id AS "requestId", name, payload
       FROM business_events WHERE org_id = $1 AND id = $2 LIMIT 1`,
      [tenant.orgId, message.eventId],
    );
    const event = row.rows[0];
    if (!event || event.orgId !== message.orgId || event.userId !== message.userId || event.requestId !== message.requestId || event.name !== message.name) {
      return undefined;
    }
    return businessEventMessageSchema.parse(event);
  });
}

function createDeliveryStore(tenant: TenantContext, env: Env): EventDeliveryStore {
  const query = <T>(run: (client: QueryClient) => Promise<T>) => withTenantDatabase(env, tenant, run);
  return {
    async claim(event) {
      return query(async (client) => {
        const inserted = await client.query(
          `INSERT INTO event_deliveries (org_id, event_id, status, started_at)
           VALUES ($1, $2, 'processing', now())
           ON CONFLICT (org_id, event_id) DO UPDATE
             SET status = 'processing', started_at = now(), completed_at = NULL, error = NULL
           WHERE event_deliveries.status = 'failed'
              OR (event_deliveries.status = 'processing' AND event_deliveries.started_at < now() - interval '1 minute')
           RETURNING event_id`,
          [tenant.orgId, event.eventId],
        );
        if (inserted.rowCount === 1) return "claimed";
        const existing = await client.query<{ status: string }>(
          "SELECT status FROM event_deliveries WHERE org_id = $1 AND event_id = $2 LIMIT 1",
          [tenant.orgId, event.eventId],
        );
        const status = existing.rows[0]?.status;
        if (status === "done") return "done";
        if (status === "refused") return "refused";
        return "busy";
      });
    },
    async complete(event) {
      await query(async (client) => {
        await client.query(
          `UPDATE event_deliveries SET status = 'done', completed_at = now(), error = NULL
           WHERE org_id = $1 AND event_id = $2`,
          [tenant.orgId, event.eventId],
        );
        await client.query(
          `UPDATE business_events SET handled_at = now(), delivery_error = NULL
           WHERE org_id = $1 AND id = $2`,
          [tenant.orgId, event.eventId],
        );
      });
    },
    async fail(event, error) {
      await query(async (client) => {
        await client.query(
          `UPDATE event_deliveries SET status = 'failed', completed_at = NULL, error = $3
           WHERE org_id = $1 AND event_id = $2`,
          [tenant.orgId, event.eventId, error.slice(0, 500)],
        );
        await client.query(
          `UPDATE business_events SET delivery_error = $3 WHERE org_id = $1 AND id = $2`,
          [tenant.orgId, event.eventId, error.slice(0, 500)],
        );
      });
    },
  };
}

async function startThresholdReport(env: Env, event: BusinessEventMessage): Promise<void> {
  // Re-check membership immediately before creating a durable job for this user.
  const tenant = await resolveTenant({ sub: event.userId, reference_id: event.orgId }, env.AUTH_DB);
  if (tenant.orgId !== event.orgId) throw new TenantResolutionError("company_membership_missing");
  const periodEnd = new Date().toISOString();
  const periodStartDate = new Date(periodEnd);
  periodStartDate.setUTCMonth(periodStartDate.getUTCMonth() - 12);
  const periodStart = periodStartDate.toISOString();

  await withTenantDatabase(env, tenant, async (client) => {
    const found = await client.query<{ starterUserId: string }>(
      "SELECT starter_user_id AS \"starterUserId\" FROM reports WHERE org_id = $1 AND run_id = $2 LIMIT 1",
      [event.orgId, event.eventId],
    );
    if (!found.rows[0]) {
      await createSalesReportRequest(client, {
        orgId: event.orgId,
        runId: event.eventId,
        starterUserId: event.userId,
        periodStart,
        periodEnd,
      });
      return;
    }
    if (found.rows[0].starterUserId !== event.userId) throw new Error("Event report task belongs to another user.");
  });

  const params = {
    tenant: { orgId: event.orgId, userId: event.userId, requestId: event.requestId },
    runId: event.eventId,
    periodStart,
    periodEnd,
  };
  try {
    await env.SALES_REPORTS.create({ id: event.eventId, params });
  } catch (error) {
    // A retry after Workflow creation reuses its stable event ID.
    try {
      const instance = await env.SALES_REPORTS.get(event.eventId);
      const status = (await instance.status()).status;
      if (!["queued", "running", "complete", "errored", "terminated"].includes(status)) throw error;
    } catch {
      throw error;
    }
  }

  await withTenantDatabase(env, tenant, async (client) => {
    await client.query(
      `UPDATE business_events
       SET payload = payload || jsonb_build_object('reportTaskId', $3::text)
       WHERE org_id = $1 AND id = $2 AND name = 'sales.threshold_reached'`,
      [event.orgId, event.eventId, event.eventId],
    );
  });
}

export async function consumeBusinessEvent(env: Env, rawMessage: unknown): Promise<EventDeliveryResult> {
  const parsed = businessEventMessageSchema.safeParse(rawMessage);
  if (!parsed.success) return "refused";
  const message = parsed.data;
  let tenant: TenantContext;
  try {
    tenant = await resolveTenant({ sub: message.userId, reference_id: message.orgId }, env.AUTH_DB);
  } catch (error) {
    if (!(error instanceof TenantResolutionError)) throw error;
    await refuseRemovedActor(env, message, `Actor authorization no longer exists: ${error.reason}.`);
    return "refused";
  }

  const event = await loadAuthoritativeEvent(tenant, env, message);
  if (!event) return "tenant_mismatch";
  return processEventOnce(event, tenant.orgId, createDeliveryStore(tenant, env), async (claimedEvent) => {
    if (claimedEvent.name === "sales.threshold_reached") await startThresholdReport(env, claimedEvent);
    // order.created is durably available through list_recent_events; processing it
    // here acknowledges the Queue delivery without exposing another tenant's row.
  });
}

export async function handleBusinessEventBatch(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  for (const message of batch.messages) {
    try {
      const result: EventDeliveryResult = await consumeBusinessEvent(env, message.body);
      if (result === "busy") message.retry({ delaySeconds: 30 });
      else message.ack();
    } catch (error) {
      const body = businessEventMessageSchema.safeParse(message.body);
      if (body.success && error instanceof TenantResolutionError) {
        const tenant = await getServiceTenant(env, body.data.orgId);
        if (tenant) await refuseRemovedActor(env, body.data, `Authority was revoked during processing: ${error.reason}.`);
        message.ack();
      } else {
        console.error({ event: "business_event_consumer_retry", error: "processing failed" });
        message.retry({ delaySeconds: 30 });
      }
    }
  }
}
