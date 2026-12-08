import { App } from "@modelcontextprotocol/ext-apps";
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { connectWidget } from "./runtime";
import { WidgetFrame } from "./frame";
import {
  parseWidgetResult,
  type ChartPoint,
  type WidgetToolResult,
  type WidgetView,
} from "./contract";
import { formatCurrency, formatInteger } from "./format";
import "./widget.css";

type Summary = {
  period?: string | null;
  entityName?: string | null;
  revenue: number | string;
  orderCount: number | string;
};

type Result = {
  points?: ChartPoint[];
  summaries?: Summary[];
  groupBy?: string;
  unit?: string;
};

type FullResult = Result & { view: WidgetView };

const fallbackView: WidgetView = { kind: "chart", title: "Sales overview" };

function chartPoints(data: Result): ChartPoint[] {
  if (Array.isArray(data.points) && data.points.length > 0) {
    return data.points.map((point) => ({ ...point, value: Number(point.value) }));
  }
  return (data.summaries ?? []).map((summary, index) => ({
    label: summary.period ?? summary.entityName ?? `Group ${index + 1}`,
    value: Number(summary.revenue),
    secondary: Number(summary.orderCount),
    secondaryLabel: "orders",
  }));
}

function BarChart() {
  const [data, setData] = useState<FullResult | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const app = new App({ name: "Stockroom Bar Chart", version: "1.0.0" }, {});
    app.ontoolresult = (result) => {
      setData(parseWidgetResult<Result>(result as WidgetToolResult, fallbackView));
      setLoading(false);
    };
    void connectWidget(app);
  }, []);

  const points = data ? chartPoints(data) : [];
  const view = data?.view ?? fallbackView;
  const peak = Math.max(...points.map((point) => point.value), 1);
  return <WidgetFrame
    view={view}
    error={data?.error}
    notice={data?.untrustedBusinessDataNotice}
    empty={!loading && points.length === 0}
    message={data?.message ?? "No sales in this range."}
  >
    <ol className="chart" aria-label={view.title}>
      {points.map((point, index) => {
        const revenue = Number(point.value);
        return <li key={`${point.label}-${index}`}>
          <div className="bar-label"><span>{point.label}</span><strong>{formatCurrency(revenue)}</strong></div>
          <div
            className="track"
            role="img"
            aria-label={`${point.label}: ${formatCurrency(revenue)}`}
          ><span style={{ width: `${Math.max(2, revenue / peak * 100)}%` }} /></div>
          {point.secondary !== undefined && point.secondary !== null &&
            <small>{formatInteger(Number(point.secondary))} {point.secondaryLabel ?? "orders"}</small>}
        </li>;
      })}
    </ol>
    {loading && <p className="widget-empty" role="status">Loading chart…</p>}
  </WidgetFrame>;
}

createRoot(document.getElementById("root")!).render(<BarChart />);
