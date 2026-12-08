import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { McpServer } from "@modelcontextprotocol/server";
import { EXTENSION_ID, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { mcpAppServerCapabilities, registerWidgetResources, widgetUris } from "../src/widgets/register.ts";

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("dashboard tools attach one widget each and name the right kind", () => {
  const index = source("../src/index.ts");
  const reports = source("../src/sales-report-tools.ts");
  assert.match(index, /registerAppTool\(server, "list_orders"/);
  assert.match(index, /registerAppTool\(server, "listOrders"/);
  assert.match(index, /resourceUri: widgetUris\.dataTable/);
  assert.match(index, /registerAppTool\(server, "get_sales_summary"/);
  assert.match(index, /resourceUri: widgetUris\.barChart/);
  assert.match(index, /registerAppTool\(server, "open_order_form"/);
  assert.match(index, /resourceUri: widgetUris\.orderForm/);
  assert.match(index, /registerAppTool\(server, "get_sales_threshold"/);
  assert.match(index, /registerAppTool\(server, "get_sales_overview"/);
  assert.match(index, /resourceUri: widgetUris\.kpiCard/);
  for (const name of ["list_customers", "list_products", "find_products", "view_draft", "get_order", "list_recent_events"]) {
    assert.match(index, new RegExp(`registerAppTool\\(server, "${name}"`), `${name} must render a widget`);
  }
  assert.match(reports, /resourceUri: widgetUris\.salesReport/);
  assert.match(index, /_meta: \{ ui: \{ resourceUri \}, "ui\/resourceUri": resourceUri \}/);
  assert.match(index, /capabilities: mcpAppServerCapabilities/);
  assert.match(index, /server\.registerTool\("create_order"/);
  assert.match(index, /createOrderForTenant\(client, tenant\.orgId, parsed\.data, threshold, createTenantEnvelope\(tenant\)\)/);
});

test("the server advertises MCP Apps support during initialization", () => {
  const server = new McpServer({ name: "widget-test", version: "1" }, {
    capabilities: mcpAppServerCapabilities,
  });
  assert.deepEqual(server.server._capabilities.extensions, {
    [EXTENSION_ID]: { mimeTypes: [RESOURCE_MIME_TYPE] },
    "io.modelcontextprotocol/tasks": {},
  });
});

test("hashed UI resources are readable with MCP Apps MIME and CSP metadata", async () => {
  const server = new McpServer({ name: "widget-test", version: "1" }, {
    capabilities: mcpAppServerCapabilities,
  });
  registerWidgetResources(server);
  for (const [key, uri] of Object.entries(widgetUris)) {
    const resource = server._registeredResources[uri];
    assert.ok(resource, `${key} must be registered at its current content-hashed URI`);
    const read = await resource.readCallback(new URL(uri), {});
    const content = read.contents[0];
    assert.equal(content.uri, uri);
    assert.equal(content.mimeType, RESOURCE_MIME_TYPE);
    assert.deepEqual(content._meta.ui.csp, { connectDomains: [], resourceDomains: [] });
    assert.match(content.text, /<script>\(function\(\)/);
  }
  for (const uri of ["orders", "sales-chart", "order-form", "task-status"].map((name) => `ui://stockroom/${name}.html`)) {
    assert.ok(server._registeredResources[uri], `keep the previous resource alias ${uri}`);
  }
});

test("widget resources are self-contained and share the same frame", () => {
  const generated = source("../src/generated/widgets.ts");
  const serialized = generated.match(/export const widgetResources = (.+) as const;/)?.[1];
  assert.ok(serialized, "build:widgets must generate the resource map");
  const widgets = JSON.parse(serialized);
  assert.deepEqual(Object.keys(widgets).sort(), ["barChart", "dataTable", "kpiCard", "orderForm", "salesReport"]);
  for (const [key, widget] of Object.entries(widgets)) {
    const html = widget.html;
    assert.match(html, /^<!doctype html>/i);
    assert.match(html, /<style>/);
    assert.match(html, /<script>\(function\(\)/);
    assert.match(html, /ui\/initialize/);
    assert.match(html, /ui\/notifications\/initialized/);
    assert.doesNotMatch(html, /__EXT_APPS_BUNDLE__/);
    assert.doesNotMatch(html, /<script[^>]+src=/i);
    const hash = createHash("sha256").update(html).digest("hex").slice(0, 12);
    assert.equal(widget.uri, `ui://stockroom/${key}-${hash}.html`);
    assert.equal(widgetUris[key], widget.uri);
  }
  assert.match(source("../src/widgets/register.ts"), /legacy URI/);
});

test("every widget renders through the shared frame and never accepts tenant fields", () => {
  for (const file of ["kpi-card.tsx", "data-table.tsx", "bar-chart.tsx", "order-form.tsx", "sales-report.tsx"]) {
    const widget = source(`../src/widgets/${file}`);
    assert.match(widget, /WidgetFrame/, `${file} must render through WidgetFrame`);
    assert.doesNotMatch(widget, /orgId|organizationId|tenantId/, `${file} must not accept a tenant override`);
    assert.doesNotMatch(widget, /dangerouslySetInnerHTML/, `${file} must render untrusted text as text`);
    assert.doesNotMatch(widget, /window\.openai/, `${file} must use the standard MCP Apps API`);
  }
  const form = source("../src/widgets/order-form.tsx");
  assert.match(form, /name: "list_customers"/);
  assert.match(form, /name: "list_products"/);
  assert.match(form, /name: "create_order"/);
  assert.match(form, /resultType !== "input_required"/);
  assert.match(form, /confirmation_token: pending\.requestState/);
  assert.match(form, /confirmation: "CREATE"/);
  assert.match(form, /realError/);
  assert.doesNotMatch(form, /Could not create the order\. Check the details and retry\./);
});
