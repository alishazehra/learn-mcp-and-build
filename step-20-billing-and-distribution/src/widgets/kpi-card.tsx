import { App } from "@modelcontextprotocol/ext-apps";
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { connectWidget } from "./runtime";
import { WidgetFrame } from "./frame";
import {
  parseWidgetResult,
  type KpiHighlight,
  type KpiItem,
  type WidgetToolResult,
  type WidgetView,
} from "./contract";
import { formatKpiValue, formatPercent } from "./format";
import "./widget.css";

type ThresholdResult = {
  threshold?: number;
  monthToDate?: number;
  additionalOrderTotalNeeded?: number | null;
  thresholdAlreadyReachedThisMonth?: boolean;
  thresholdDisabled?: boolean;
};

type Result = ThresholdResult & {
  kpis?: KpiItem[];
  highlights?: KpiHighlight[];
};

type FullResult = Result & { view: WidgetView };

const fallbackView: WidgetView = { kind: "kpi", title: "Sales at a glance" };

/** Old threshold results still render as cards until the KPI tool takes over. */
function kpiItems(data: Result): KpiItem[] {
  if (Array.isArray(data.kpis) && data.kpis.length > 0) return data.kpis;
  if (typeof data.threshold !== "number") return [];
  const reached = data.thresholdAlreadyReachedThisMonth === true;
  return [
    { id: "target", label: "Monthly target", value: data.threshold, format: "currency" },
    { id: "mtd", label: "Month to date", value: data.monthToDate ?? 0, format: "currency" },
    {
      id: "remaining",
      label: reached ? "Over target" : "Still needed",
      value: reached ? 0 : data.additionalOrderTotalNeeded ?? 0,
      format: "currency",
      tone: reached ? "good" : "warn",
    },
  ];
}

function KpiCard() {
  const [data, setData] = useState<FullResult | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const app = new App({ name: "Stockroom KPI Cards", version: "1.0.0" }, {});
    app.ontoolresult = (result) => {
      setData(parseWidgetResult<Result>(result as WidgetToolResult, fallbackView));
      setLoading(false);
    };
    void connectWidget(app);
  }, []);

  const items = data ? kpiItems(data) : [];
  const view = data?.view ?? fallbackView;
  return <WidgetFrame
    view={view}
    error={data?.error}
    notice={data?.untrustedBusinessDataNotice}
    empty={!loading && items.length === 0}
    message={data?.message ?? "No sales figures for this period."}
  >
    <section className="kpi-grid" aria-label={view.title}>
      {items.map((item, index) => <article
        key={item.id ?? `${item.label}-${index}`}
        className={`kpi-tile tone-${item.tone ?? "neutral"}`}
      >
        <p className="kpi-label">{item.label}</p>
        <p className="kpi-value">{formatKpiValue(item.value, item.format ?? "text")}</p>
        {item.change !== undefined && item.change !== null && Number.isFinite(item.change) &&
          <p className={`kpi-change ${item.change >= 0 ? "up" : "down"}`}>
            {formatPercent(item.change, true)} {item.changeLabel ?? "vs previous period"}
          </p>}
      </article>)}
    </section>
    {data?.highlights && data.highlights.length > 0 && <dl className="kpi-highlights">
      {data.highlights.map((highlight, index) => <div key={`${highlight.label}-${index}`}>
        <dt>{highlight.label}</dt>
        <dd>{highlight.value}</dd>
      </div>)}
    </dl>}
    {loading && <p className="widget-empty" role="status">Loading sales figures…</p>}
  </WidgetFrame>;
}

createRoot(document.getElementById("root")!).render(<KpiCard />);
