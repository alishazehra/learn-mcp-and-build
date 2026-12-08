import { App } from "@modelcontextprotocol/ext-apps";
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { connectWidget } from "./runtime";
import { WidgetFrame } from "./frame";
import {
  parseWidgetResult,
  type TableColumn,
  type TableRow,
  type WidgetToolResult,
  type WidgetView,
} from "./contract";
import { formatCell } from "./format";
import "./widget.css";

type Order = { id: string; customerName: string; status: string; placedAt: string };

type Result = {
  columns?: TableColumn[];
  rows?: TableRow[];
  orders?: Order[];
  nextCursor?: string | null;
  limit?: number;
  offset?: number;
};

type FullResult = Result & { view: WidgetView };

const fallbackView: WidgetView = { kind: "table", title: "Records" };

const orderColumns: TableColumn[] = [
  { key: "customerName", label: "Customer" },
  { key: "placedAt", label: "Placed", format: "date" },
  { key: "status", label: "Status" },
  { key: "id", label: "Order ID" },
];

function tableData(data: Result): { columns: TableColumn[]; rows: TableRow[] } {
  if (Array.isArray(data.columns) && data.columns.length > 0 && Array.isArray(data.rows)) {
    return { columns: data.columns, rows: data.rows };
  }
  const orders = data.orders ?? [];
  return {
    columns: orderColumns,
    rows: orders.map((order) => ({
      id: order.id,
      customerName: order.customerName,
      placedAt: order.placedAt,
      status: order.status,
    })),
  };
}

function DataTable() {
  const [data, setData] = useState<FullResult | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const app = new App({ name: "Stockroom Data Table", version: "1.0.0" }, {});
    app.ontoolresult = (result) => {
      setData(parseWidgetResult<Result>(result as WidgetToolResult, fallbackView));
      setLoading(false);
    };
    void connectWidget(app);
  }, []);

  const table = data ? tableData(data) : { columns: orderColumns, rows: [] };
  const view = data?.view ?? fallbackView;
  const empty = !loading && table.rows.length === 0;
  return <WidgetFrame
    view={view}
    error={data?.error}
    notice={data?.untrustedBusinessDataNotice}
    empty={empty}
    message={data?.message ?? "No rows to show for this selection."}
  >
    {table.rows.length > 0 && <div className="table-wrap">
      <table aria-label={view.title}>
        <thead><tr>{table.columns.map((column) => <th
          key={column.key}
          scope="col"
          className={column.align === "end" ? "num" : undefined}
        >{column.label}</th>)}</tr></thead>
        <tbody>{table.rows.map((row, index) => <tr key={String(row.id ?? index)}>
          {table.columns.map((column) => <td
            key={column.key}
            className={column.align === "end" ? "num" : column.key.toLowerCase().endsWith("id") ? "id" : undefined}
          >{formatCell(row[column.key], column.format)}</td>)}
        </tr>)}</tbody>
      </table>
    </div>}
    {data?.nextCursor && <p className="table-more" role="status">More rows are available. Ask for the next page.</p>}
    {loading && <p className="widget-empty" role="status">Loading records…</p>}
  </WidgetFrame>;
}

createRoot(document.getElementById("root")!).render(<DataTable />);
