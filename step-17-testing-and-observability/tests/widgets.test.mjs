import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { McpServer } from "@modelcontextprotocol/server";
import { EXTENSION_ID, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { mcpAppServerCapabilities, registerWidgetResources, widgetUris } from "../src/widgets/register.ts";

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("existing order and sales tools attach their standard MCP App resources", () => {
  const index = source("../src/index.ts");
  const registration = source("../src/widgets/register.ts");
  assert.match(index, /registerAppTool\(server, "list_orders"/);
  assert.match(index, /registerAppTool\(server, "listOrders"/);
  assert.match(index, /resourceUri: widgetUris\.orders/);
  assert.match(index, /registerAppTool\(server, "get_sales_summary"/);
  assert.match(index, /resourceUri: widgetUris\.salesChart/);
  assert.match(index, /registerAppTool\(server, "open_order_form"/);
  assert.match(index, /resourceUri: widgetUris\.orderForm/);
  assert.match(index, /_meta: \{ ui: \{ resourceUri \}, "ui\/resourceUri": resourceUri \}/);
  assert.match(index, /capabilities: mcpAppServerCapabilities/);
  assert.match(registration, /extensions: \{/);
  assert.match(registration, /\[EXTENSION_ID\]: \{ mimeTypes: \[RESOURCE_MIME_TYPE\] \}/);
  assert.match(registration, /_meta: \{ ui \}/);
  assert.match(registration, /mimeType: RESOURCE_MIME_TYPE, text: html, _meta: \{ ui \}/);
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
  for (const uri of ["orders", "sales-chart", "order-form"].map((name) => `ui://stockroom/${name}.html`)) {
    assert.ok(server._registeredResources[uri], `keep the previous resource alias ${uri}`);
  }
});

test("widget resources are self-contained and the order form calls tenant-scoped tools", () => {
  const generated = source("../src/generated/widgets.ts");
  const serialized = generated.match(/export const widgetResources = (.+) as const;/)?.[1];
  assert.ok(serialized, "build:widgets must generate the resource map");
  const widgets = JSON.parse(serialized);
  assert.deepEqual(Object.keys(widgets).sort(), ["orderForm", "orders", "salesChart", "taskStatus"]);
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
  const form = source("../src/widgets/order-form.tsx");
  assert.match(form, /name: "list_customers"/);
  assert.match(form, /name: "list_products"/);
  assert.match(form, /name: "create_order"/);
  assert.match(form, /resultType !== "input_required"/);
  assert.match(form, /confirmation_token: pending\.requestState/);
  assert.match(form, /confirmation: "CREATE"/);
  assert.match(form, /realError/);
  assert.doesNotMatch(form, /Could not create the order\. Check the details and retry\./);
  assert.doesNotMatch(form, /orgId|organizationId|window\.open/);
});
