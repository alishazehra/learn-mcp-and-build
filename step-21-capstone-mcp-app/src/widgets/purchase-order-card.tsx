import { App } from "@modelcontextprotocol/ext-apps";
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { connectWidget } from "./runtime";
import { parseWidgetResult } from "./contract";
import { formatCell } from "./format";
import { WidgetFrame } from "./frame";
import type { TableColumn, TableRow } from "./contract";
import "./widget.css";

type PurchaseOrderPayload = {
  purchaseOrders?: TableRow[];
  order?: TableRow;
  columns?: TableColumn[];
  rows?: TableRow[];
  canDecide?: boolean;
  error?: string | null;
};

type ToolResult = {
  structuredContent?: Record<string, any>;
  content?: Array<{ text?: string }>;
  isError?: boolean;
  resultType?: string;
  requestState?: string;
};

const fallback = { kind: "report" as const, title: "Purchase orders" };
const defaultColumns: TableColumn[] = [
  { key: "supplierName", label: "Supplier" },
  { key: "status", label: "Status" },
  { key: "total", label: "Total", format: "currency", align: "end" },
  { key: "createdAt", label: "Created", format: "date" },
];

function PurchaseOrderCard() {
  const [app] = useState(() => new App({ name: "Purchase order card", version: "1.0.0" }, {}));
  const [data, setData] = useState<PurchaseOrderPayload & { view?: typeof fallback }>({});
  const [pending, setPending] = useState<{ id: string; decision: "approved" | "rejected"; requestState: string } | null>(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    app.ontoolresult = ({ structuredContent, content }) => {
      const parsed = parseWidgetResult<PurchaseOrderPayload>({ structuredContent, content }, fallback);
      setData(parsed);
      setMessage(parsed.error ?? "");
    };
    void connectWidget(app);
  }, [app]);

  const rows = data.rows ?? data.purchaseOrders ?? (data.order ? [data.order] : []);
  const columns = data.columns?.length ? data.columns : defaultColumns;

  async function decide(id: string, decision: "approved" | "rejected") {
    setMessage("Asking the server…");
    try {
      const response = await app.callServerTool({
        name: "approve_purchase_order",
        arguments: { purchaseOrderId: id, decision },
      }) as ToolResult;
      if (response.resultType === "input_required" && response.requestState) {
        setPending({ id, decision, requestState: response.requestState });
        setMessage(`Confirmation needed. Approve or reject again to confirm this ${decision} decision.`);
        return;
      }
      const output = response.structuredContent ?? {};
      setMessage(String(output.error ?? `Purchase order ${decision}.`));
    } catch (error) {
      setMessage(`Could not update the purchase order: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function confirm() {
    if (!pending) return;
    try {
      const response = await app.callServerTool({
        name: "approve_purchase_order",
        arguments: { purchaseOrderId: pending.id, decision: pending.decision, confirmation_token: pending.requestState, confirmation: "DECIDE" },
      }) as ToolResult;
      const output = response.structuredContent ?? {};
      setMessage(String(output.error ?? `Purchase order ${pending.decision}.`));
      setPending(null);
    } catch (error) {
      setMessage(`Could not confirm: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return <WidgetFrame view={data.view ?? fallback} error={data.error} empty={rows.length === 0} message="No purchase orders yet.">
    <ul className="po-list">
      {rows.map((row, index) => <li key={String(row.id ?? index)} className="po-card">
        <strong>{String(row.supplierName ?? row.id ?? "Purchase order")}</strong>
        <span className={`po-status po-${String(row.status ?? "unknown")}`}>{String(row.status ?? "unknown")}</span>
        {row.total !== undefined && <span>{formatCell(row.total, "currency")}</span>}
        {data.canDecide && row.status === "pending_approval" && row.id
          ? <div className="po-actions">
            <button type="button" onClick={() => decide(String(row.id), "approved")}>Approve</button>
            <button type="button" onClick={() => decide(String(row.id), "rejected")}>Reject</button>
          </div>
          : null}
      </li>)}
    </ul>
    {pending && <button type="button" onClick={confirm}>Confirm {pending.decision === "approved" ? "approval" : "rejection"}</button>}
    {message && <p role="status">{message}</p>}
  </WidgetFrame>;
}

createRoot(document.getElementById("root")!).render(<PurchaseOrderCard />);
