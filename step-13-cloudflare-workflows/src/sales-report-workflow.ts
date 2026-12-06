import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { QueryClient } from "./db";
import { resolveTenant, TenantResolutionError, type TenantContext, type TenantEnvelope } from "./tenant";
import { withTenantDatabase } from "./tenant-router";
import { getSalesReport, publishSalesReport, readSalesReportPage, saveSalesReportForApproval, updateSalesReportState } from "./db/sales-reports";
import { addSalesReportPage, emptySalesReportAccumulator, reportApprovalEventSchema, salesReportParamsSchema, salesReportSummary, type ReportApprovalEvent, type SalesReportAccumulator, type SalesReportParams } from "./sales-report-types";
import type { Env } from "./env";

const APPROVAL_EVENT = "report_approval";
const APPROVAL_TIMEOUT = "7 days";

type ReportRunResult = Readonly<{ runId: string; status: "published" | "refused" | "failed" }>;

function serviceTenant(envelope: TenantEnvelope, routing: { orgName: string; tier: "shared" | "dedicated"; databaseBindingName: "SHARED_DB" | "ENTERPRISE_DB" }): TenantContext {
  return {
    orgId: envelope.orgId,
    orgName: routing.orgName,
    userId: envelope.userId,
    role: "member",
    tier: routing.tier,
    plan: routing.tier === "dedicated" ? "enterprise" : "shared",
    databaseMode: routing.tier,
    databaseBindingName: routing.databaseBindingName,
  };
}

async function withCurrentTenant<T>(env: Env, envelope: TenantEnvelope, run: (client: QueryClient) => Promise<T>): Promise<T> {
  const tenant = await resolveTenant({ sub: envelope.userId, reference_id: envelope.orgId }, env.AUTH_DB);
  return withTenantDatabase(env, tenant, run);
}

async function withReportServiceTenant<T>(env: Env, envelope: TenantEnvelope, run: (client: QueryClient) => Promise<T>): Promise<T> {
  const routing = await env.AUTH_DB.prepare(
    `SELECT organization.name AS orgName, tenants.tier AS tier,
            tenants.database_binding_name AS databaseBindingName
     FROM tenants JOIN organization ON organization.id = tenants.org_id
     WHERE tenants.org_id = ?1 LIMIT 1`,
  ).bind(envelope.orgId).first<{
    orgName: string;
    tier: "shared" | "dedicated";
    databaseBindingName: "SHARED_DB" | "ENTERPRISE_DB";
  }>();
  if (!routing ||
      (routing.tier !== "shared" && routing.tier !== "dedicated") ||
      (routing.tier === "shared" && routing.databaseBindingName !== "SHARED_DB") ||
      (routing.tier === "dedicated" && routing.databaseBindingName !== "ENTERPRISE_DB")) {
    throw new Error("The report's company routing is no longer available.");
  }
  return withTenantDatabase(env, serviceTenant(envelope, routing), run);
}

async function setReportState(
  env: Env,
  params: SalesReportParams,
  status: string,
  currentStep: string,
  error: string | null = null,
): Promise<void> {
  const changed = await withReportServiceTenant(env, params.tenant, (client) => updateSalesReportState(client, {
    orgId: params.tenant.orgId,
    runId: params.runId,
    starterUserId: params.tenant.userId,
    status,
    currentStep,
    error,
  }));
  if (!changed) throw new Error("The report request no longer exists for this company.");
}

async function authorizePublish(env: Env, params: SalesReportParams, approverUserId: string): Promise<boolean> {
  try {
    const [starter, approver] = await Promise.all([
      resolveTenant({ sub: params.tenant.userId, reference_id: params.tenant.orgId }, env.AUTH_DB),
      resolveTenant({ sub: approverUserId, reference_id: params.tenant.orgId }, env.AUTH_DB),
    ]);
    if (starter.orgId !== params.tenant.orgId || approver.orgId !== params.tenant.orgId || approver.role !== "admin") return false;
    return withReportServiceTenant(env, params.tenant, async (client) => {
      const report = await getSalesReport(client, params.tenant.orgId, params.runId);
      return report?.starterUserId === params.tenant.userId && report.approverUserId === approverUserId;
    });
  } catch (error) {
    if (error instanceof TenantResolutionError) return false;
    throw error;
  }
}

export class SalesReportWorkflow extends WorkflowEntrypoint<Env, SalesReportParams> {
  async run(event: WorkflowEvent<SalesReportParams>, step: WorkflowStep): Promise<ReportRunResult> {
    const parsed = salesReportParamsSchema.safeParse(event.payload);
    if (!parsed.success) throw new Error("The sales report workflow parameters are invalid.");
    const params = parsed.data;

    try {
      await step.do("mark report as running", async () => {
        await setReportState(this.env, params, "running", "Reading orders");
        return { status: "running" as const };
      });

      let accumulator: SalesReportAccumulator = emptySalesReportAccumulator();
      let cursor: { placedAt: string; orderId: string } | null = null;
      let pageNumber = 1;
      do {
        const pageResult = await step.do(`read and summarize page ${pageNumber}`, {
          retries: { limit: 3, delay: "5 seconds", backoff: "exponential" },
        }, async () => {
          const page = await withCurrentTenant(this.env, params.tenant, (client) => readSalesReportPage(client, {
            orgId: params.tenant.orgId,
            periodStart: params.periodStart,
            periodEnd: params.periodEnd,
            cursor,
          }));
          await setReportState(this.env, params, "running", `Read ${pageNumber} page${pageNumber === 1 ? "" : "s"}`);
          return { accumulator: addSalesReportPage(accumulator, page), nextCursor: page.nextCursor };
        });
        accumulator = pageResult.accumulator;
        cursor = pageResult.nextCursor;
        pageNumber += 1;
      } while (cursor !== null);

      const summary = salesReportSummary(accumulator, params.periodStart, params.periodEnd);
      await step.do("save report and wait for approval", async () => {
        const tenant = await resolveTenant({ sub: params.tenant.userId, reference_id: params.tenant.orgId }, this.env.AUTH_DB);
        const saved = await withTenantDatabase(this.env, tenant, (client) => saveSalesReportForApproval(client, {
          orgId: params.tenant.orgId,
          runId: params.runId,
          starterUserId: params.tenant.userId,
          summary,
        }));
        if (!saved) throw new Error("The report request no longer exists for this company.");
        return { status: "awaiting_approval" as const };
      });

      let approval: ReportApprovalEvent;
      try {
        const approvalEvent = await step.waitForEvent<ReportApprovalEvent>("wait for admin approval", {
          type: APPROVAL_EVENT,
          timeout: APPROVAL_TIMEOUT,
        });
        const parsedApproval = reportApprovalEventSchema.safeParse(approvalEvent.payload);
        if (!parsedApproval.success || parsedApproval.data.orgId !== params.tenant.orgId || parsedApproval.data.runId !== params.runId) {
          await step.do("refuse mismatched approval event", async () => {
            await setReportState(this.env, params, "refused", "Approval did not match this report", "Approval was not valid for this report.");
            return { status: "refused" as const };
          });
          return { runId: params.runId, status: "refused" };
        }
        approval = parsedApproval.data;
      } catch {
        await step.do("refuse report after approval timeout", async () => {
          await setReportState(this.env, params, "refused", "Approval timed out", "Approval was not received before the 7-day deadline.");
          return { status: "refused" as const };
        });
        return { runId: params.runId, status: "refused" };
      }

      const published = await step.do("recheck authority and publish report", {
        retries: { limit: 3, delay: "5 seconds", backoff: "exponential" },
      }, async () => {
        const before = await withReportServiceTenant(this.env, params.tenant, (client) => getSalesReport(client, params.tenant.orgId, params.runId));
        if (before?.status === "published") return true;
        if (!before || before.starterUserId !== params.tenant.userId || before.approverUserId !== approval.approverUserId) {
          await setReportState(this.env, params, "refused", "Approval could not be verified", "The approval could not be verified; the report was not published.");
          return false;
        }
        const allowed = await authorizePublish(this.env, params, approval.approverUserId);
        if (!allowed) {
          await setReportState(this.env, params, "refused", "Membership changed before publish", "The approver is no longer an admin or the report starter is no longer a company member.");
          return false;
        }
        const starter = await resolveTenant({ sub: params.tenant.userId, reference_id: params.tenant.orgId }, this.env.AUTH_DB);
        await withTenantDatabase(this.env, starter, (client) => publishSalesReport(client, {
          orgId: params.tenant.orgId,
          runId: params.runId,
          starterUserId: params.tenant.userId,
          approverUserId: approval.approverUserId,
          periodStart: params.periodStart,
          periodEnd: params.periodEnd,
          summary,
        }));
        return true;
      });

      if (!published) return { runId: params.runId, status: "refused" };
      await step.do("record published status", async () => {
        await setReportState(this.env, params, "published", "Published");
        return { status: "published" as const };
      });
      return { runId: params.runId, status: "published" };
    } catch (error) {
      const refused = error instanceof TenantResolutionError;
      const errorMessage = refused
        ? "A required company member no longer has access; the report was not published."
        : "The report could not be completed. Start a new report or contact the company admin.";
      await step.do("record final report outcome", async () => {
        await setReportState(this.env, params, refused ? "refused" : "failed", refused ? "Refused" : "Failed", errorMessage);
        return { status: refused ? "refused" as const : "failed" as const };
      }).catch(() => undefined);
      if (refused) return { runId: params.runId, status: "refused" };
      throw new Error(errorMessage);
    }
  }
}
