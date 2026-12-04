import { EXTENSION_ID, registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { widgetResources } from "../generated/widgets.ts";

const resources = [
  ["Orders table", "ui://stockroom/orders.html", widgetResources.orders],
  ["Sales chart", "ui://stockroom/sales-chart.html", widgetResources.salesChart],
  ["Order entry form", "ui://stockroom/order-form.html", widgetResources.orderForm],
] as const;

export const mcpAppServerCapabilities = {
  extensions: {
    [EXTENSION_ID]: { mimeTypes: [RESOURCE_MIME_TYPE] },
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
