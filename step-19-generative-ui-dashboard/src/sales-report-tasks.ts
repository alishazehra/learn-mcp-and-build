import { z } from "zod";
import { CancelTaskRequestV2Schema, GetTaskRequestV2Schema, UpdateTaskRequestV2Schema } from "@modelcontextprotocol/ext-tasks/core/v2";
import type { Env } from "./env";
import { findLatestAwaitingSalesReport, getSalesReport, updateSalesReportState } from "./db/sales-reports";
import { formatSalesReportSummaryText } from "./sales-report-types";
import type { TenantContext } from "./tenant";
import { resolveTenant } from "./tenant";
import { withTenantDatabase } from "./tenant-router";
import { getUserStateStub, salesReportTaskStorageKey, SALES_REPORT_TASK_RETENTION_MS } from "./user-state";
import { UNTRUSTED_BUSINESS_DATA_NOTICE } from "./untrusted-data";

const responseSchema = z.object({
  action: z.enum(["accept", "decline", "cancel"]),
  content: z.record(
    z.string().min(1).max(80),
    z.union([z.string().max(100), z.number().finite(), z.boolean(), z.array(z.string().max(100)).max(10)]),
  ).refine((content) => Object.keys(content).length <= 10).optional(),
}).strict();
const updateRequestSchema = z.object({
  taskId: z.string().uuid(),
  inputResponses: z.record(z.string().min(1).max(100), responseSchema).refine((responses) => Object.keys(responses).length <= 10),
}).strict();

const TASK_NOT_FOUND = "Task was not found.";
const TASK_KEY = "confirm_18_month_report";
const taskNotFound = (id: string | number | null) => Response.json({
  jsonrpc: "2.0", id,
  error: { code: -32602, message: TASK_NOT_FOUND },
}, { status: 400 });

type JsonRpcRequest = { jsonrpc?: string; id?: string | number | null; method?: string; params?: unknown };
type TaskResult = { jsonrpc: "2.0"; id: string | number | null; result: Record<string, unknown> };

async function getReport(env: Env, tenant: TenantContext, taskId: string) {
  return withTenantDatabase(env, tenant, (client) => getSalesReport(client, tenant.orgId, taskId));
}

export async function cancelSalesReport(env: Env, tenant: TenantContext, taskId: string) {
  const report = await getReport(env, tenant, taskId);
  if (!report) return null;
  if (report.starterUserId !== tenant.userId && tenant.role !== "admin") return null;
  if (report.starterUserId !== tenant.userId && tenant.role !== "admin") return null;
  if (report.status === "cancelled") return { taskId, status: "cancelled" as const, reason: "cancelled by user" };
  if (["published", "failed", "refused"].includes(report.status)) return null;

  const workflow = await env.SALES_REPORTS.get(report.runId);
  const workflowStatus = (await workflow.status()).status;
  if (["complete", "errored"].includes(workflowStatus)) return null;
  if (workflowStatus !== "terminated") await workflow.terminate();
  await withTenantDatabase(env, tenant, (client) => updateSalesReportState(client, {
    orgId: tenant.orgId, runId: report.runId, starterUserId: report.starterUserId,
    status: "cancelled", currentStep: "Cancelled by user", error: "cancelled by user",
  }));
  return { taskId, status: "cancelled" as const, reason: "cancelled by user" };
}

function iso(value: Date | string | null | undefined): string {
  if (!value) return new Date().toISOString();
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

async function cancelForMembershipLoss(env: Env, tenant: TenantContext, report: NonNullable<Awaited<ReturnType<typeof getReport>>>): Promise<void> {
  const message = "The task was cancelled because its starter is no longer a company member.";
  await (await env.SALES_REPORTS.get(report.runId)).terminate().catch(() => undefined);
  await withTenantDatabase(env, tenant, (client) => updateSalesReportState(client, {
    orgId: tenant.orgId, runId: report.runId, starterUserId: report.starterUserId,
    status: "refused", currentStep: "Cancelled: company membership ended", error: message,
  })).catch(() => undefined);
}

async function taskSnapshot(env: Env, tenant: TenantContext, taskId: string): Promise<Record<string, unknown> | undefined> {
  let report = await getReport(env, tenant, taskId);
  if (!report) return undefined;

  if (report.status === "awaiting_confirmation") {
    try {
      const current = await resolveTenant({ sub: report.starterUserId, reference_id: tenant.orgId }, env.AUTH_DB);
      if (current.orgId !== tenant.orgId) throw new Error("Company membership changed.");
    } catch {
      await cancelForMembershipLoss(env, tenant, report);
      report = await getReport(env, tenant, taskId) ?? report;
    }
  }

  let workflowStatus = "unknown";
  try { workflowStatus = (await (await env.SALES_REPORTS.get(taskId)).status()).status; }
  catch { /* The report row remains the durable task record if Workflow retention expires. */ }

  const createdAt = iso(report.createdAt);
  const lastUpdatedAt = iso(report.updatedAt);
  const common = { taskId, createdAt, lastUpdatedAt, ttlMs: SALES_REPORT_TASK_RETENTION_MS, pollIntervalMs: 1500 };
  if (report.status === "awaiting_confirmation") {
    return {
      ...common, status: "input_required",
      statusMessage: "Confirm whether to run this 18-month report.",
      inputRequests: {
        [TASK_KEY]: {
          method: "elicitation/create",
          params: {
            mode: "form",
            message: "This sales report covers 18 months of orders. Confirm to continue or decline to cancel the report.",
            requestedSchema: {
              type: "object", properties: { confirm: { type: "boolean", title: "Run the 18-month report?" } }, required: ["confirm"],
            },
          },
        },
      },
    };
  }
  if (workflowStatus === "terminated" || report.currentStep.startsWith("Cancelled")) {
    return { ...common, status: "cancelled", statusMessage: report.error ?? report.currentStep };
  }
  if (workflowStatus === "errored" || report.status === "failed") {
    return {
      ...common, status: "failed", statusMessage: report.currentStep,
      error: { code: -32603, message: report.error ?? "The sales report failed." },
    };
  }
  if (workflowStatus === "complete") {
    const summary = report.reportJson;
    const result = summary ? {
      content: [{ type: "text", text: `${UNTRUSTED_BUSINESS_DATA_NOTICE}\n\n${formatSalesReportSummaryText(summary)}` }],
      structuredContent: { ...summary, untrustedBusinessDataNotice: UNTRUSTED_BUSINESS_DATA_NOTICE },
    } : { content: [{ type: "text", text: report.error ?? `Report finished: ${report.currentStep}.` }], isError: report.status !== "published" };
    return { ...common, status: "completed", statusMessage: report.currentStep, result };
  }
  if (workflowStatus === "waiting") {
    return {
      ...common, status: "input_required", statusMessage: report.currentStep,
      inputRequests: {},
    };
  }
  return { ...common, status: "working", statusMessage: report.currentStep };
}

async function updateTask(env: Env, tenant: TenantContext, raw: unknown): Promise<boolean> {
  const parsed = updateRequestSchema.safeParse(raw);
  if (!parsed.success) return false;
  const report = await getReport(env, tenant, parsed.data.taskId);
  if (!report || report.starterUserId !== tenant.userId) return false;
  try {
    const current = await resolveTenant({ sub: tenant.userId, reference_id: tenant.orgId }, env.AUTH_DB);
    if (current.orgId !== tenant.orgId) throw new Error("Company membership changed.");
  } catch {
    await cancelForMembershipLoss(env, tenant, report);
    return false;
  }
  const response = parsed.data.inputResponses[TASK_KEY];
  if (!response) return true;
  const accepted = response.action === "accept" && response.content?.confirm === true;
  const state = getUserStateStub(env, tenant.orgId, tenant.userId);
  let stored = await state.getSalesReportTask(report.runId);
  if (!stored && report.status === "awaiting_confirmation") stored = await state.rememberSalesReportTask(report.runId);
  if (!stored) return false;
  const matchingFinal = accepted ? stored.confirmation === "confirmed" : stored.confirmation === "declined";
  if (matchingFinal) return true;
  if (stored.confirmation === "confirmed" || stored.confirmation === "declined") return false;
  if (!["queued", "running", "awaiting_confirmation"].includes(report.status)) return false;

  const claim = await state.beginSalesReportResponse(report.runId, accepted);
  if (!claim) return false;
  if (!claim.shouldApply) {
    return accepted
      ? claim.record.confirmation === "confirmed" || claim.record.confirmation === "confirming"
      : claim.record.confirmation === "declined" || claim.record.confirmation === "declining";
  }
  try {
    if (accepted) {
      await (await env.SALES_REPORTS.get(report.runId)).sendEvent({
        type: "report_confirmation",
        payload: { orgId: tenant.orgId, runId: report.runId, userId: tenant.userId, confirmed: true },
      });
    } else {
      await (await env.SALES_REPORTS.get(report.runId)).terminate();
      await withTenantDatabase(env, tenant, (client) => updateSalesReportState(client, {
        orgId: tenant.orgId, runId: report.runId, starterUserId: report.starterUserId,
        status: "refused", currentStep: "Cancelled: 18-month report declined", error: "The 18-month report was declined.",
      }));
    }
    await state.finishSalesReportResponse(report.runId, accepted);
    return true;
  } catch (error) {
    await state.resetSalesReportResponse(report.runId);
    throw error;
  }
}

export async function respondToSalesReportConfirmation(
  env: Env,
  tenant: TenantContext,
  taskId: string | undefined,
  confirmed: boolean,
): Promise<string | null> {
  const state = getUserStateStub(env, tenant.orgId, tenant.userId);
  let record = taskId ? await state.getSalesReportTask(taskId) : null;
  console.log(`LOOKUP taskId=${taskId ?? "<missing>"} org=${tenant.orgId} user=${tenant.userId} key=${taskId ? salesReportTaskStorageKey(tenant.orgId, tenant.userId, taskId) : `${tenant.orgId}:${tenant.userId}:latest_sales_report_task`} found=${Boolean(record)}`);
  if (!record) {
    const latest = await withTenantDatabase(env, tenant, (client) =>
      findLatestAwaitingSalesReport(client, tenant.orgId, tenant.userId),
    );
    if (latest) {
      taskId = latest.runId;
      record = await state.getSalesReportTask(taskId) ?? await state.rememberSalesReportTask(taskId);
    } else {
      record = await state.latestSalesReportTask();
      taskId = record?.taskId;
    }
  }
  if (!record || !taskId) return null;
  console.log(`LOOKUP taskId=${taskId} org=${tenant.orgId} user=${tenant.userId} key=${salesReportTaskStorageKey(tenant.orgId, tenant.userId, taskId)} found=true`);
  const accepted = await updateTask(env, tenant, {
    taskId,
    inputResponses: {
      [TASK_KEY]: { action: confirmed ? "accept" : "decline", content: { confirm: confirmed } },
    },
  });
  return accepted ? taskId : null;
}

export async function handleSalesTaskRequest(request: JsonRpcRequest, env: Env, tenant: TenantContext): Promise<Response | undefined> {
  if (request.method !== "tasks/get" && request.method !== "tasks/update" && request.method !== "tasks/cancel") return undefined;
  const id = request.id ?? null;
  const result = (value: Record<string, unknown>): Response => Response.json({ jsonrpc: "2.0", id, result: value } satisfies TaskResult);

  if (request.method === "tasks/get") {
    const parsed = GetTaskRequestV2Schema.safeParse(request);
    if (!parsed.success) return taskNotFound(id);
    const snapshot = await taskSnapshot(env, tenant, parsed.data.params.taskId);
    return snapshot ? result(snapshot) : taskNotFound(id);
  }

  if (request.method === "tasks/update") {
    const parsed = UpdateTaskRequestV2Schema.safeParse(request);
    if (!parsed.success) return taskNotFound(id);
    const report = await getReport(env, tenant, parsed.data.params.taskId);
    if (!report || report.starterUserId !== tenant.userId) return taskNotFound(id);
    try {
      const accepted = await updateTask(env, tenant, parsed.data.params);
      if (!accepted) return taskNotFound(id);
      return result({});
    } catch {
      return taskNotFound(id);
    }
  }

  const parsed = CancelTaskRequestV2Schema.safeParse(request);
  if (!parsed.success) return taskNotFound(id);
  return Response.json({
    jsonrpc: "2.0", id,
    error: { code: -32600, message: "Task cancellation requires typed confirmation. Use cancel_sales_report and type CANCEL." },
  }, { status: 403 });
}
