import { App } from "@modelcontextprotocol/ext-apps";
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { connectWidget } from "./runtime";
import { parseWidgetResult } from "./contract";
import { formatCell } from "./format";
import { WidgetFrame } from "./frame";
import type { TableColumn, TableRow } from "./contract";
import "./widget.css";

type StockPayload = {
  products?: TableRow[];
  columns?: TableColumn[];
  rows?: TableRow[];
  error?: string | null;
};

const fallback = { kind: "table" as const, title: "Products and stock" };
const defaultColumns: TableColumn[] = [
  { key: "name", label: "Product" },
  { key: "sku", label: "SKU" },
  { key: "onHand", label: "On hand", format: "integer", align: "end" },
  { key: "reorderPoint", label: "Reorder at", format: "integer", align: "end" },
  { key: "unitPrice", label: "Price", format: "currency", align: "end" },
];

function StockTable() {
  const [data, setData] = useState<StockPayload & { view?: typeof fallback }>({});
  useEffect(() => {
    const app = new App({ name: "Stock table", version: "1.0.0" }, {});
    app.ontoolresult = ({ structuredContent, content }) => {
      setData(parseWidgetResult<StockPayload>({ structuredContent, content }, fallback));
    };
    void connectWidget(app);
  }, []);

  const rows = data.rows ?? data.products ?? [];
  const columns = data.columns?.length ? data.columns : defaultColumns;
  return <WidgetFrame view={data.view ?? fallback} error={data.error} empty={rows.length === 0} message="No products match.">
    <table className="data-table">
      <thead><tr>{columns.map((column) => <th key={column.key} className={column.align === "end" ? "end" : undefined}>{column.label}</th>)}</tr></thead>
      <tbody>
        {rows.map((row, index) => <tr key={String(row.id ?? index)} className={row.lowStock ? "low-stock" : undefined}>
          {columns.map((column) => <td key={column.key} className={column.align === "end" ? "end" : undefined}>{formatCell(row[column.key], column.format)}</td>)}
        </tr>)}
      </tbody>
    </table>
  </WidgetFrame>;
}

createRoot(document.getElementById("root")!).render(<StockTable />);
