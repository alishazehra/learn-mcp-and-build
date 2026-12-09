import { EXTENSION_ID, registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { TASKS_EXTENSION_ID_V2 } from "@modelcontextprotocol/ext-tasks/core/v2";
import type { McpServer } from "@modelcontextprotocol/server";
import { widgetResources } from "../generated/widgets.ts";

/**
 * One tool result shows one widget. The names match the four inventory screens:
 * stock table, reorder form, purchase-order card and KPI dashboard.
 */
export const widgetUris = {
  stockTable: widgetResources.stockTable.uri,
  reorderForm: widgetResources.reorderForm.uri,
  purchaseOrderCard: widgetResources.purchaseOrderCard.uri,
  kpiDashboard: widgetResources.kpiDashboard.uri,
} as const;

const resources = [
  ["Stock table", widgetUris.stockTable, widgetResources.stockTable.html],
  ["Reorder form", widgetUris.reorderForm, widgetResources.reorderForm.html],
  ["Purchase order card", widgetUris.purchaseOrderCard, widgetResources.purchaseOrderCard.html],
  ["KPI dashboard", widgetUris.kpiDashboard, widgetResources.kpiDashboard.html],
  // Keep the original fixed URIs alive for hosts that cached earlier declarations.
  ["Data table (legacy URI)", "ui://stockroom/orders.html", widgetResources.stockTable.html],
  ["Bar chart (legacy URI)", "ui://stockroom/sales-chart.html", widgetResources.kpiDashboard.html],
  ["Order entry form (legacy URI)", "ui://stockroom/order-form.html", widgetResources.reorderForm.html],
  ["Sales report (legacy URI)", "ui://stockroom/task-status.html", widgetResources.purchaseOrderCard.html],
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
