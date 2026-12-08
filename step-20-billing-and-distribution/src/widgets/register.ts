import { EXTENSION_ID, registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { TASKS_EXTENSION_ID_V2 } from "@modelcontextprotocol/ext-tasks/core/v2";
import type { McpServer } from "@modelcontextprotocol/server";
import { widgetResources } from "../generated/widgets.ts";

/**
 * One tool result shows one widget. The names here match the five widgets the
 * model can choose between: KPI card, table, chart, form and report.
 */
export const widgetUris = {
  kpiCard: widgetResources.kpiCard.uri,
  dataTable: widgetResources.dataTable.uri,
  barChart: widgetResources.barChart.uri,
  orderForm: widgetResources.orderForm.uri,
  salesReport: widgetResources.salesReport.uri,
} as const;

const resources = [
  ["KPI cards", widgetUris.kpiCard, widgetResources.kpiCard.html],
  ["Data table", widgetUris.dataTable, widgetResources.dataTable.html],
  ["Bar chart", widgetUris.barChart, widgetResources.barChart.html],
  ["Order entry form", widgetUris.orderForm, widgetResources.orderForm.html],
  ["Sales report", widgetUris.salesReport, widgetResources.salesReport.html],
  // Keep the original fixed URIs alive for hosts that cached the first tool declaration.
  ["Data table (legacy URI)", "ui://stockroom/orders.html", widgetResources.dataTable.html],
  ["Bar chart (legacy URI)", "ui://stockroom/sales-chart.html", widgetResources.barChart.html],
  ["Order entry form (legacy URI)", "ui://stockroom/order-form.html", widgetResources.orderForm.html],
  ["Sales report (legacy URI)", "ui://stockroom/task-status.html", widgetResources.salesReport.html],
] as const;

export const mcpAppServerCapabilities = {
  extensions: {
    [EXTENSION_ID]: { mimeTypes: [RESOURCE_MIME_TYPE] },
    [TASKS_EXTENSION_ID_V2]: {},
  },
};

export function registerWidgetResources(server: McpServer): void {
  for (const [name, uri, html] of resources) {
    const ui = { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: false };
    registerAppResource(server, name, uri, { _meta: { ui } }, async () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html, _meta: { ui } }],
    }));
  }
}
