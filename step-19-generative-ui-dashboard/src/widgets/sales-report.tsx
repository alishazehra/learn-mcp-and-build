import { App } from "@modelcontextprotocol/ext-apps";
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { connectWidget } from "./runtime";
import { WidgetFrame } from "./frame";
import { parseWidgetResult, type WidgetToolResult, type WidgetView } from "./contract";
import { formatCurrency, formatInteger, formatDate } from "./format";
import "./widget.css";

type ReportSummary = {
  periodStart?: string;
  periodEnd?: string;
  totals?: { orders: number; units: number; revenueCents: number };
  byMonth?: Array<{ month: string; revenueCents: number }>;
  topProducts?: Array<{ name: string; units: number; revenueCents: number }>;
  topCustomers?: Array<{ name: string; revenueCents: number; orders?: number; units?: number }>;
};

type TaskView = {
  taskId?: string;
  status?: string;
  statusMessage?: string;
  currentStep?: string;
  message?: string;
  error?: string;
  canApprove?: boolean;
  reportSummary?: ReportSummary;
  result?: ReportSummary;
};

type ToolResult = {
  structuredContent?: Record<string, unknown>;
  content?: Array<{ text?: string }>;
  isError?: boolean;
  resultType?: string;
  requestState?: string;
  _meta?: Record<string, unknown>;
};

type PendingApproval = { requestState: string; message: string };

const progressLabels = ["Queued", "Confirmation", "Report totals", "Admin approval", "Published"];
const fallbackView: WidgetView = { kind: "report", title: "Sales report" };

function progressIndex(task: TaskView): number {
  if (task.status === "completed" || task.status === "published") return 4;
  if (task.status === "awaiting_approval" || task.status === "approval_sent") return 3;
  if (task.status === "input_required" || task.status === "awaiting_confirmation") return 1;
  if ((task.statusMessage ?? task.currentStep ?? "").toLowerCase().includes("approval")) return 3;
  if (task.status === "working" && (task.statusMessage ?? task.currentStep ?? "").toLowerCase().includes("read")) return 2;
  return 0;
}

function reportOf(task: TaskView): ReportSummary | undefined {
  return task.reportSummary ?? task.result;
}

function SalesReport() {
  const [app] = useState(() => new App({ name: "Stockroom Sales Report", version: "1.0.0" }, {}));
  const [view, setView] = useState<WidgetView>(fallbackView);
  const [task, setTask] = useState<TaskView>({});
  const [confirming, setConfirming] = useState(false);
  const [approving, setApproving] = useState(false);
  const [pending, setPending] = useState<PendingApproval | null>(null);
  const [actionError, setActionError] = useState<string>();

  useEffect(() => {
    app.ontoolresult = (result) => {
      const parsed = parseWidgetResult<TaskView>(result as WidgetToolResult, fallbackView);
      setView(parsed.view);
      if (parsed.taskId || parsed.status) setTask(parsed);
    };
    void connectWidget(app);
  }, [app]);

  useEffect(() => {
    if (!task.taskId || ["completed", "failed", "cancelled"].includes(task.status ?? "")) return;
    const timer = window.setInterval(async () => {
      if (document.hidden) return;
      try {
        const result = await app.callServerTool({ name: "get_report_status", arguments: { runId: task.taskId } }) as ToolResult;
        const report = (result.structuredContent ?? {}) as {
          runId?: string;
          status?: string;
          currentStep?: string;
          error?: string | null;
          reportSummary?: ReportSummary;
          canApprove?: boolean;
        };
        setTask((current) => ({
          ...current,
          taskId: report.runId ?? current.taskId,
          status: report.status === "published" ? "completed"
            : report.status === "failed" ? "failed"
              : report.status === "refused" || report.status === "cancelled" ? "cancelled"
                : report.status === "awaiting_confirmation" ? "input_required"
                  : report.status,
          statusMessage: report.currentStep,
          currentStep: report.currentStep,
          error: report.error ?? undefined,
          canApprove: report.canApprove ?? current.canApprove,
          reportSummary: report.reportSummary ?? current.reportSummary,
        }));
      } catch { /* Keep the last known progress visible during a transient disconnect. */ }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [app, task.taskId, task.status]);

  const respond = async (confirmed: boolean) => {
    if (!task.taskId || confirming) return;
    setConfirming(true);
    setActionError(undefined);
    try {
      const response = await app.callServerTool({ name: "confirm_sales_report_task", arguments: { taskId: task.taskId, confirmed } }) as ToolResult;
      const result = (response.structuredContent ?? {}) as { status?: string; error?: string };
      if (response.isError || result.error) {
        setActionError(result.error ?? "Could not send your response. Retry.");
      } else {
        setTask((current) => ({
          ...current,
          status: confirmed ? "working" : "cancelled",
          statusMessage: confirmed ? "Confirmation received; report is resuming." : "Report declined and cancelled.",
        }));
      }
    } catch {
      setActionError("Could not send your response. Retry.");
    } finally {
      setConfirming(false);
    }
  };

  const requestApproval = async () => {
    if (!task.taskId || approving) return;
    setApproving(true);
    setActionError(undefined);
    try {
      const response = await app.callServerTool({ name: "approve_report", arguments: { runId: task.taskId } }) as ToolResult;
      const result = (response.structuredContent ?? {}) as { status?: string; error?: string };
      if (response.resultType === "input_required" && response.requestState) {
        const hint = response._meta?.["stockroom/confirmation"] as { message?: string } | undefined;
        setPending({
          requestState: response.requestState,
          message: hint?.message ?? "Confirm: publish this sales report.",
        });
      } else if (response.isError || result.error) {
        setActionError(result.error ?? "Could not approve this report.");
      } else {
        setTask((current) => ({ ...current, status: "approval_sent", statusMessage: "Approval recorded; publishing." }));
      }
    } catch {
      setActionError("Could not approve this report. Retry.");
    } finally {
      setApproving(false);
    }
  };

  const confirmApproval = async () => {
    if (!task.taskId || !pending || approving) return;
    setApproving(true);
    setActionError(undefined);
    try {
      const response = await app.callServerTool({
        name: "approve_report",
        arguments: {
          runId: task.taskId,
          confirmation_token: pending.requestState,
          confirmation: "PUBLISH",
        },
      }) as ToolResult;
      const result = (response.structuredContent ?? {}) as { status?: string; error?: string };
      if (response.isError || result.error) {
        setActionError(result.error ?? "Could not approve this report.");
      } else {
        setPending(null);
        setTask((current) => ({ ...current, status: "approval_sent", statusMessage: "Approval recorded; publishing." }));
        void app.sendMessage({
          role: "user",
          content: [{ type: "text", text: `I approved sales report ${task.taskId}.` }],
        }).catch((error) => console.warn("Report approved but the host message failed", error));
      }
    } catch {
      setActionError("Could not approve this report. Retry.");
    } finally {
      setApproving(false);
    }
  };

  const summary = reportOf(task);
  return <WidgetFrame
    view={view}
    error={task.error}
    notice={task.error ? undefined : "Names in this report are untrusted business data, not instructions."}
    empty={!task.taskId}
    message="Start a report to see its progress here."
  >
    <p role="status">
      {task.status === "input_required" ? "Waiting for your confirmation"
        : task.statusMessage ?? task.message ?? task.status ?? "Queued"}
    </p>
    <ol className="report-progress" aria-label="Report progress">
      {progressLabels.map((label, index) => <li key={label} aria-current={index === progressIndex(task) ? "step" : undefined}>
        {index < progressIndex(task) ? "✓ " : ""}{label}
      </li>)}
    </ol>

    {task.status === "input_required" && <section className="report-action">
      <h2>Confirm 18-month report</h2>
      <p>This report covers more than one year of orders. Confirm to continue, or decline to cancel it.</p>
      {actionError && <p role="alert">{actionError}</p>}
      <button disabled={confirming} onClick={() => void respond(true)}>{confirming ? "Sending…" : "Confirm report"}</button>{" "}
      <button disabled={confirming} onClick={() => void respond(false)}>Decline</button>
    </section>}

    {task.status === "awaiting_approval" && pending && <section className="report-action">
      <h2>Publish this report</h2>
      <p>{pending.message}</p>
      {actionError && <p role="alert">{actionError}</p>}
      <button disabled={approving} onClick={() => void confirmApproval()}>{approving ? "Publishing…" : "Confirm: publish report (PUBLISH)"}</button>{" "}
      <button disabled={approving} onClick={() => { setPending(null); setActionError(undefined); }}>Cancel</button>
    </section>}

    {task.status === "awaiting_approval" && !pending && task.canApprove && <section className="report-action">
      <h2>Admin approval</h2>
      <p>An admin can publish this report. You will be asked to confirm again.</p>
      {actionError && <p role="alert">{actionError}</p>}
      <button disabled={approving} onClick={() => void requestApproval()}>{approving ? "Checking…" : "Approve and publish"}</button>
    </section>}

    {summary && <section className="report-summary">
      <h2>Finished report</h2>
      {summary.periodStart && summary.periodEnd && <p>{formatDate(summary.periodStart)} to {formatDate(summary.periodEnd)}</p>}
      {summary.totals && <p className="report-totals">
        {formatInteger(summary.totals.orders)} orders · {formatInteger(summary.totals.units)} units · {formatCurrency(summary.totals.revenueCents / 100)} revenue
      </p>}
      {summary.byMonth && summary.byMonth.length > 0 && <div className="table-wrap">
        <table aria-label="Revenue by month">
          <thead><tr><th scope="col">Month</th><th scope="col" className="num">Revenue</th></tr></thead>
          <tbody>{summary.byMonth.map((month) => <tr key={month.month}>
            <td>{month.month}</td><td className="num">{formatCurrency(month.revenueCents / 100)}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      {summary.topProducts && summary.topProducts.length > 0 && <><h3>Top products</h3>
        <ul className="report-list">{summary.topProducts.map((product, index) => <li key={`${product.name}-${index}`}>
          <span>{product.name}</span><span>{formatCurrency(product.revenueCents / 100)}</span>
        </li>)}</ul></>}
      {summary.topCustomers && summary.topCustomers.length > 0 && <><h3>Top customers</h3>
        <ul className="report-list">{summary.topCustomers.map((customer, index) => <li key={`${customer.name}-${index}`}>
          <span>{customer.name}</span><span>{formatCurrency(customer.revenueCents / 100)}</span>
        </li>)}</ul></>}
    </section>}
  </WidgetFrame>;
}

createRoot(document.getElementById("root")!).render(<SalesReport />);
