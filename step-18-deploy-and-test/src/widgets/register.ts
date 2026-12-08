import { EXTENSION_ID, registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { TASKS_EXTENSION_ID_V2 } from "@modelcontextprotocol/ext-tasks/core/v2";
import type { McpServer } from "@modelcontextprotocol/server";
import { widgetResources } from "../generated/widgets.ts";

export const widgetUris = {
  orders: widgetResources.orders.uri,
  salesChart: widgetResources.salesChart.uri,
  orderForm: widgetResources.orderForm.uri,
  taskStatus: widgetResources.taskStatus.uri,
} as const;

const resources = [
  ["Orders table", widgetUris.orders, widgetResources.orders.html],
  ["Sales chart", widgetUris.salesChart, widgetResources.salesChart.html],
  ["Order entry form", widgetUris.orderForm, widgetResources.orderForm.html],
  ["Task status", widgetUris.taskStatus, widgetResources.taskStatus.html],
  // Keep original URIs alive for hosts that cached the first tool declaration.
  ["Orders table (legacy URI)", "ui://stockroom/orders.html", widgetResources.orders.html],
  ["Sales chart (legacy URI)", "ui://stockroom/sales-chart.html", widgetResources.salesChart.html],
  ["Order entry form (legacy URI)", "ui://stockroom/order-form.html", widgetResources.orderForm.html],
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
