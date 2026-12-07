import { App } from "@modelcontextprotocol/ext-apps";
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { connectWidget } from "./runtime";
import "./widget.css";

type TaskView = { taskId?: string; status?: string; statusMessage?: string; currentStep?: string; message?: string; result?: { totals?: { orders: number; units: number; revenueCents: number }; byMonth?: Array<{ month: string; revenueCents: number }> }; error?: string };
const progressLabels = ["Queued", "Confirmation", "Report totals", "Admin approval", "Published"];

function progressIndex(task: TaskView): number {
  if (task.status === "completed" || task.status === "published") return 4;
  if (task.status === "awaiting_approval") return 3;
  if (task.status === "input_required" || task.status === "awaiting_confirmation") return 1;
  if ((task.statusMessage ?? task.currentStep ?? "").toLowerCase().includes("approval")) return 3;
  if (task.status === "working" && (task.statusMessage ?? task.currentStep ?? "").toLowerCase().includes("read")) return 2;
  return 0;
}

function TaskStatus() {
  const [app] = useState(() => new App({ name: "Stockroom Task Status", version: "1.0.0" }, {}));
  const [task, setTask] = useState<TaskView>({});
  const [confirming, setConfirming] = useState(false);
  const [actionError, setActionError] = useState<string>();
  useEffect(() => {
    app.ontoolresult = (toolResult) => {
      const result = (toolResult.structuredContent ?? toolResult) as TaskView;
      if (result.taskId) setTask(result);
    };
    void connectWidget(app);
  }, [app]);
  useEffect(() => {
    if (!task.taskId || ["completed", "failed", "cancelled"].includes(task.status ?? "")) return;
    const timer = window.setInterval(async () => {
      try {
        const result = await app.callServerTool({ name: "get_report_status", arguments: { runId: task.taskId } });
        const report = (result.structuredContent ?? {}) as { runId?: string; status?: string; currentStep?: string; error?: string | null; reportSummary?: TaskView["result"] };
        setTask({ taskId: report.runId, status: report.status === "published" ? "completed" : report.status === "failed" ? "failed" : report.status === "refused" || report.status === "cancelled" ? "cancelled" : report.status === "awaiting_confirmation" ? "input_required" : report.status === "awaiting_approval" ? "awaiting_approval" : "working", statusMessage: report.currentStep, currentStep: report.currentStep, error: report.error ?? undefined, result: report.reportSummary ?? undefined });
      } catch { /* Keep the last known progress visible during a transient disconnect. */ }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [app, task.taskId, task.status]);
  const respond = async (confirmed: boolean) => {
    if (!task.taskId || confirming) return;
    setConfirming(true);
    setActionError(undefined);
    try {
      const response = await app.callServerTool({ name: "confirm_sales_report_task", arguments: { taskId: task.taskId, confirmed } });
      const result = (response.structuredContent ?? {}) as { status?: string; error?: string };
      if (response.isError || result.error) {
        setActionError(result.error ?? "Could not send your response. Retry.");
      } else {
        setTask((current) => ({ ...current, status: confirmed ? "working" : "cancelled", statusMessage: confirmed ? "Confirmation received; report is resuming." : "Report declined and cancelled." }));
      }
    } catch {
      setActionError("Could not send your response. Retry.");
    } finally {
      setConfirming(false);
    }
  };
  return <main>
    <h1>Sales report</h1>
    {!task.taskId ? <p>Start a report to see its progress here.</p> : <>
      <p role="status">{task.status === "input_required" ? "Waiting for your confirmation" : task.statusMessage ?? task.message ?? task.status ?? "Queued"}</p>
      <ol aria-label="Report progress">
        {progressLabels.map((label, index) => <li key={label} aria-current={index === progressIndex(task) ? "step" : undefined}>
          {index < progressIndex(task) ? "✓ " : ""}{label}
        </li>)}
      </ol>
      {task.error && <p>{task.error}</p>}
      {task.status === "input_required" && <section><h2>Confirm 18-month report</h2>
        <p>This report covers more than one year of orders. Confirm to continue, or decline to cancel it.</p>
        {actionError && <p role="alert">{actionError}</p>}
        <button disabled={confirming} onClick={() => void respond(true)}>{confirming ? "Sending…" : "Confirm report"}</button>{" "}
        <button disabled={confirming} onClick={() => void respond(false)}>Decline</button>
      </section>}
      {task.result && <section><h2>Finished report</h2>
        <p>{task.result.totals?.orders ?? 0} orders · {task.result.totals?.units ?? 0} units · ${((task.result.totals?.revenueCents ?? 0) / 100).toFixed(2)} revenue</p>
        <ul>{task.result.byMonth?.map((month) => <li key={month.month}>{month.month}: ${(month.revenueCents / 100).toFixed(2)}</li>)}</ul>
      </section>}
    </>}
  </main>;
}
createRoot(document.getElementById("root")!).render(<TaskStatus />);
