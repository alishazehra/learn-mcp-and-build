import { App } from "@modelcontextprotocol/ext-apps";
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { connectWidget } from "./runtime";
import { parseWidgetResult } from "./contract";
import { WidgetFrame } from "./frame";
import { formatKpiValue } from "./format";
import type { KpiItem } from "./contract";
import "./widget.css";

type DashboardPayload = {
  kpis?: KpiItem[];
  highlights?: Array<{ label: string; value: string }>;
  error?: string | null;
};

const fallback = { kind: "kpi" as const, title: "Inventory dashboard" };

function KpiDashboard() {
  const [data, setData] = useState<DashboardPayload & { view?: typeof fallback }>({});
  useEffect(() => {
    const app = new App({ name: "KPI dashboard", version: "1.0.0" }, {});
    app.ontoolresult = ({ structuredContent, content }) => {
      setData(parseWidgetResult<DashboardPayload>({ structuredContent, content }, fallback));
    };
    void connectWidget(app);
  }, []);

  const kpis = data.kpis ?? [];
  return <WidgetFrame view={data.view ?? fallback} error={data.error} empty={kpis.length === 0} message="No dashboard numbers yet.">
    <ul className="kpi-grid">
      {kpis.map((kpi) => <li key={kpi.id ?? kpi.label} className={`kpi kpi-${kpi.tone ?? "neutral"}`}>
        <span className="kpi-label">{kpi.label}</span>
        <strong className="kpi-value">{formatKpiValue(kpi.value, kpi.format)}</strong>
        {kpi.change !== undefined && kpi.change !== null && <small>{kpi.change > 0 ? "+" : ""}{(kpi.change * 100).toFixed(1)}% {kpi.changeLabel ?? ""}</small>}
      </li>)}
    </ul>
    {data.highlights?.length
      ? <dl className="highlights">{data.highlights.map((item) => <React.Fragment key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd></React.Fragment>)}</dl>
      : null}
  </WidgetFrame>;
}

createRoot(document.getElementById("root")!).render(<KpiDashboard />);
