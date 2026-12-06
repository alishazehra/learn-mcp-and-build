import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Env } from "./env";
import { createSalesReportRequest, getSalesReport, recordSalesReportApproval, undoSalesReportApproval, updateSalesReportState } from "./db/sales-reports";
import { withTenantDatabase } from "./tenant-router";
import { createTenantEnvelope, hasTenantRole, resolveTenant, type TenantContext } from "./tenant";
import { toolInputSchemas } from "./tenant-inputs";
import { formatSalesReportSummaryText, type SalesReportSummary } from "./sales-report-types";

const reportStatuses = ["queued", "running", "awaiting_approval", "approval_sent", "published", "refused", "failed"] as const;
const totalsSchema = z.object({ orders: z.number().int().nonnegative(), units: z.number().int().nonnegative(), revenueCents: z.number().int().nonnegative() }).strict();
const topProductSchema = z.object({ productId: z.string(), sku: z.string(), name: z.string(), units: z.number().int().nonnegative(), revenueCents: z.number().int().nonnegative() }).strict();
const topCustomerSchema = z.object({ customerId: z.string(), name: z.string(), orders: z.number().int().nonnegative(), units: z.number().int().nonnegative(), revenueCents: z.number().int().nonnegative() }).strict();
const monthSchema = z.object({ month: z.string(), orders: z.number().int().nonnegative(), units: z.number().int().nonnegative(), revenueCents: z.number().int().nonnegative() }).strict();

const startOutputSchema = z.object({
  runId: z.string().uuid().nullable(),
  status: z.enum(reportStatuses).nullable(),
  currentStep: z.string().nullable(),
  error: z.string().nullable(),
}).strict();
const statusOutputSchema = z.object({
  runId: z.string().uuid().nullable(),
  status: z.enum(reportStatuses).nullable(),
  currentStep: z.string().nullable(),
  error: z.string().nullable(),
  workflowStatus: z.string().nullable(),
  reportSummary: z.object({
    periodStart: z.string(),
    periodEnd: z.string(),
    totals: totalsSchema,
    byMonth: z.array(monthSchema),
    topProducts: z.array(topProductSchema),
    topCustomers: z.array(topCustomerSchema),
    truncated: z.boolean(),
  }).strict().nullable(),
}).strict();
const approvalOutputSchema = z.object({
  runId: z.string().uuid().nullable(),
  status: z.enum(reportStatuses).nullable(),
  error: z.string().nullable(),
}).strict();

function toolResponse(output: Record<string, unknown>, message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    structuredContent: output,
  };
}

function lastYearWindow(now: Date) {
  const periodEnd = now.toISOString();
  const periodStartDate = new Date(now);
  periodStartDate.setUTCFullYear(periodStartDate.getUTCFullYear() - 1);
  return { periodStart: periodStartDate.toISOString(), periodEnd };
}

function statusReportSummary(summary: SalesReportSummary) {
  const limit = 20;
  return {
    periodStart: summary.periodStart,
    periodEnd: summary.periodEnd,
    totals: summary.totals,
    byMonth: summary.byMonth,
    topProducts: summary.byProduct.slice(0, limit),
    topCustomers: summary.byCustomer.slice(0, limit),
    truncated: summary.byProduct.length > limit || summary.byCustomer.length > limit,
  };
}

export function registerSalesReportTools(
  server: McpServer,
  tenant: TenantContext,
  env: Env,
  checkWriteLimit: () => Promise<string | undefined>,
): void {
  server.registerTool("start_sales_report", {
    title: "Start a one-year sales report",
    description: "Start a durable report for the last year of this company's orders. It reads sales in pages, totals sales by month, product, and customer, then waits up to seven days for an admin to approve publication. Returns a run ID immediately.",
    inputSchema: toolInputSchemas.start_sales_report,
    outputSchema: startOutputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  }, async () => {
    const limited = await checkWriteLimit();
    if (limited) return toolResponse({ runId: null, status: null, currentStep: null, error: limited }, limited);

    const runId = crypto.randomUUID();
    const envelope = createTenantEnvelope(tenant);
    const { periodStart, periodEnd } = lastYearWindow(new Date());
    try {
      await withTenantDatabase(env, tenant, (client) => createSalesReportRequest(client, {
        orgId: tenant.orgId,
        runId,
        starterUserId: tenant.userId,
        periodStart,
        periodEnd,
      }));
      await env.SALES_REPORTS.create({
        id: runId,
        params: { tenant: envelope, runId, periodStart, periodEnd },
      });
      const output = { runId, status: "queued" as const, currentStep: "Queued", error: null };
      return toolResponse(output, `Sales report started. Run ID: ${runId}.`);
    } catch {
      await withTenantDatabase(env, tenant, (client) =>
        updateSalesReportState(client, {
          orgId: tenant.orgId,
          runId,
          starterUserId: tenant.userId,
          status: "failed",
          currentStep: "Could not start workflow",
          error: "The report workflow could not be started. Retry with a new report.",
        }),
      ).catch(() => undefined);
      return toolResponse({ runId: null, status: null, currentStep: null, error: "The report workflow could not be started. Retry with a new report." }, "The report workflow could not be started. Retry with a new report.");
    }
  });

  server.registerTool("get_report_status", {
    title: "Check a sales report run",
    description: "Check a sales report run from this company. Returns its current step, safe error summary, workflow status, and the finished report's totals and top products and customers when published.",
    inputSchema: toolInputSchemas.get_report_status,
    outputSchema: statusOutputSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  }, async ({ runId }) => {
    try {
      const report = await withTenantDatabase(env, tenant, (client) => getSalesReport(client, tenant.orgId, runId));
      if (!report) {
        return toolResponse({
          runId: null, status: null, currentStep: null,
          error: "Report was not found in this company.", workflowStatus: null, reportSummary: null,
        }, "Report was not found in this company.");
      }
      let workflowStatus: string | null = null;
      let workflowError: string | null = null;
      try {
        const instance = await env.SALES_REPORTS.get(runId);
        const snapshot = await instance.status();
        workflowStatus = snapshot.status;
        if (snapshot.error) workflowError = "The Workflow ended with an error. Contact a company admin.";
      } catch {
        workflowStatus = null;
      }
      const reportSummary = report.status === "published" && report.reportJson
        ? statusReportSummary(report.reportJson)
        : null;
      const output = {
        runId,
        status: report.status as typeof reportStatuses[number],
        currentStep: report.currentStep,
        error: report.error ?? workflowError,
        workflowStatus,
        reportSummary: reportSummary ?? null,
      };
      const message = reportSummary && report.reportJson
        ? `Report ${runId}: Published.\n\n${formatSalesReportSummaryText(report.reportJson)}`
        : `Report ${runId}: ${report.status} — ${report.currentStep}.`;
      return toolResponse(output, message);
    } catch {
      return toolResponse({
        runId: null, status: null, currentStep: null,
        error: "Could not read report status. Retry the request.", workflowStatus: null, reportSummary: null,
      }, "Could not read report status. Retry the request.");
    }
  });

  server.registerTool("approve_report", {
    title: "Approve a sales report",
    description: "Approve a report from this company so its Workflow can recheck current membership and publish it. Company admins only; publication is refused if the approver is demoted or the report starter is removed before publishing.",
    inputSchema: toolInputSchemas.approve_report,
    outputSchema: approvalOutputSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  }, async ({ runId }) => {
    const denied = (error: string) => toolResponse({ runId: null, status: null, error }, error);
    if (!hasTenantRole(tenant, "admin")) return denied("Forbidden: only a current company admin can approve a report.");
    const limited = await checkWriteLimit();
    if (limited) return denied(limited);

    try {
      const currentAdmin = await resolveTenant({ sub: tenant.userId, reference_id: tenant.orgId }, env.AUTH_DB);
      if (currentAdmin.role !== "admin") return denied("Forbidden: only a current company admin can approve a report.");
      const existing = await withTenantDatabase(env, tenant, (client) => getSalesReport(client, tenant.orgId, runId));
      if (!existing) return denied("Report was not found in this company.");
      if (existing.status === "approval_sent" && existing.approverUserId === tenant.userId) {
        return toolResponse({ runId, status: "approval_sent", error: null }, `Approval for report ${runId} was already recorded.`);
      }
      if (existing.status !== "awaiting_approval") return denied("This report is not waiting for approval.");

      const recorded = await withTenantDatabase(env, tenant, (client) => recordSalesReportApproval(client, {
        orgId: tenant.orgId,
        runId,
        approverUserId: tenant.userId,
      }));
      if (!recorded) {
        const latest = await withTenantDatabase(env, tenant, (client) => getSalesReport(client, tenant.orgId, runId));
        if (latest?.status === "approval_sent" && latest.approverUserId === tenant.userId) {
          return toolResponse({ runId, status: "approval_sent", error: null }, `Approval for report ${runId} was already recorded.`);
        }
        return denied("This report is no longer waiting for approval.");
      }

      try {
        const instance = await env.SALES_REPORTS.get(runId);
        await instance.sendEvent({
          type: "report_approval",
          payload: { orgId: tenant.orgId, runId, approverUserId: tenant.userId },
        });
      } catch {
        await withTenantDatabase(env, tenant, (client) => undoSalesReportApproval(client, {
          orgId: tenant.orgId,
          runId,
          approverUserId: tenant.userId,
        })).catch(() => undefined);
        return denied("The approval event could not be delivered. The report remains available for approval.");
      }
      return toolResponse({ runId, status: "approval_sent", error: null }, `Approval recorded for report ${runId}. The Workflow will recheck current membership before publishing.`);
    } catch {
      return denied("Could not approve this report. Retry the request.");
    }
  });
}
