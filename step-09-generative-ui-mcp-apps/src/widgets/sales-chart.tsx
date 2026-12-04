import { App } from "@modelcontextprotocol/ext-apps";
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { connectWidget } from "./runtime";
import "./widget.css";

type Summary = { period: string | null; entityName: string | null; revenue: number; orderCount: number };
type Result = { groupBy?: string; summaries?: Summary[]; error?: string };

function SalesChart() {
  const [data, setData] = useState<Result>({});
  const [message, setMessage] = useState("Loading sales summary…");

  useEffect(() => {
    const app = new App({ name: "Stockroom Sales Chart", version: "1.0.0" }, {});
    app.ontoolresult = ({ structuredContent, content }) => {
      const output = (structuredContent ?? parseText(content)) as Result;
      setData(output);
      setMessage(output.error ?? ((output.summaries?.length ?? 0) ? "" : "No sales in this range."));
    };
    void connectWidget(app);
  }, []);

  const summaries = data.summaries ?? [];
  const peak = Math.max(...summaries.map((row) => Number(row.revenue)), 1);
  return <main>
    <h1>Sales {data.groupBy ? `by ${data.groupBy}` : "summary"}</h1>
    {message && <p role="status">{message}</p>}
    <ol className="chart" aria-label="Revenue by group">
      {summaries.map((row, index) => {
        const label = row.period ?? row.entityName ?? `Group ${index + 1}`;
        const revenue = Number(row.revenue);
        return <li key={`${label}-${index}`}>
          <div className="bar-label"><span>{label}</span><strong>{new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" }).format(revenue)}</strong></div>
          <div className="track" role="img" aria-label={`${label}: ${revenue} revenue`}><span style={{ width: `${Math.max(2, revenue / peak * 100)}%` }} /></div>
          <small>{row.orderCount} orders</small>
        </li>;
      })}
    </ol>
  </main>;
}

function parseText(content: Array<{ text?: string }> = []): Result {
  try { return JSON.parse(content.find((item) => item.text)?.text ?? "{}"); }
  catch { return { error: "The sales result could not be displayed." }; }
}

createRoot(document.getElementById("root")!).render(<SalesChart />);
