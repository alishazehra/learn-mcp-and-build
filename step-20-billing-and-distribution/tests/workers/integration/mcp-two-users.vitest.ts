import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { createMcpHandler } from "agents/mcp/server";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { widgetUris } from "../../../src/widgets/register.ts";
import { createSalesMcpServer } from "../../../src/index.ts";
import type { Env } from "../../../src/env.ts";
import type { TenantContext } from "../../../src/tenant.ts";
import evalSet from "../../../evals/prompts.json";

// Miniflare starts D1 empty; apply this step's real auth migrations once so
// tools that read D1 (the playbook, membership) behave as they do deployed.
const authMigrations = import.meta.glob("../../../migrations/*.sql", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

type Row = Record<string, unknown>;
type CompanyData = { customers: Row[]; products: Row[]; orders: Row[]; orderItems: Row[] };

// Miniflare cannot host Postgres, so the tenant database layer is replaced by
// an in-memory store that enforces the same rule the RLS policies do: every
// query is answered only from the company resolved by the server.
const fakeDb = vi.hoisted(() => {
  const companies = new Map<string, CompanyData>();
  const calls: { orgId: string; sql: string; values: unknown[] }[] = [];

  function dataFor(orgId: string): CompanyData {
    let data = companies.get(orgId);
    if (!data) {
      data = { customers: [], products: [], orders: [], orderItems: [] };
      companies.set(orgId, data);
    }
    return data;
  }

  function customerName(orgId: string, customerId: unknown): string | undefined {
    return dataFor(orgId).customers.find((customer) => customer.id === customerId)?.name as string | undefined;
  }

  function clientFor(orgId: string) {
    return {
      async query(sql: string, values: unknown[] = []) {
        calls.push({ orgId, sql, values });
        if (/^\s*SELECT/i.test(sql) && sql.includes("org_id = $1") && values[0] !== orgId) {
          throw new Error("a query ran with a company other than the resolved tenant");
        }
        const data = dataFor(orgId);

        if (/INSERT INTO orders/i.test(sql)) {
          const id = crypto.randomUUID();
          const placedAt = new Date().toISOString();
          data.orders.push({ id, customerId: values[1], status: "pending", placedAt });
          return { rows: [{ id, placed_at: placedAt }], rowCount: 1 };
        }
        if (/INSERT INTO order_items/i.test(sql)) {
          const row = { lineNumber: values[2], productId: values[3], quantity: values[4], unitPrice: values[5] };
          data.orderItems.push({ orderId: values[1], ...row });
          return { rows: [row], rowCount: 1 };
        }
        if (/INSERT INTO business_events/i.test(sql)) return { rows: [], rowCount: 1 };
        if (/FROM business_events/i.test(sql)) return { rows: [] };
        if (/FROM orders o JOIN order_items oi/i.test(sql)) return { rows: [{ total: 0 }] };
        if (sql.includes("FROM customers") && sql.includes("id = $2")) {
          const found = data.customers.find((customer) => customer.id === values[1]);
          return { rows: found ? [found] : [], rowCount: found ? 1 : 0 };
        }
        if (sql.includes("FROM products") && sql.includes("ANY($2::uuid[])")) {
          const rows = data.products
            .filter((product) => (values[1] as unknown[]).includes(product.id))
            .map((product) => ({ id: product.id, unit_price: product.unitPrice }));
          return { rows, rowCount: rows.length };
        }

        if (sql.includes("FROM customers") && !sql.includes("JOIN")) {
          const search = values[1] as string | null;
          const limit = (values[2] as number | undefined) ?? 20;
          const offset = (values[3] as number | undefined) ?? 0;
          const matched = search
            ? data.customers.filter((customer) => String(customer.name).toLowerCase().includes(search.replaceAll("%", "").toLowerCase()))
            : data.customers;
          return { rows: matched.slice(offset, offset + limit) };
        }
        if (sql.includes("FROM products") && !sql.includes("JOIN")) {
          const search = values[1] as string | null;
          const limit = (values[2] as number | undefined) ?? 20;
          const offset = (values[3] as number | undefined) ?? 0;
          const matched = search
            ? data.products.filter((product) => String(product.name).toLowerCase().includes(search.replaceAll("%", "").toLowerCase()))
            : data.products;
          return { rows: matched.slice(offset, offset + limit) };
        }
        if (sql.includes("SUM(i.quantity * i.unit_price)")) {
          const groups = new Map<string, Row>();
          for (const order of data.orders) {
            const month = `${String(order.placedAt).slice(0, 7)}-01`;
            const revenue = data.orderItems
              .filter((item) => item.orderId === order.id)
              .reduce((sum, item) => sum + Number(item.unitPrice) * Number(item.quantity), 0);
            const existing = groups.get(month) ?? {
              period: month, entityId: null, entityName: null, revenue: 0, orderCount: 0,
            };
            groups.set(month, {
              ...existing,
              revenue: Number(existing.revenue) + revenue,
              orderCount: Number(existing.orderCount) + 1,
            });
          }
          return { rows: [...groups.values()] };
        }
        if (sql.includes("FROM orders o")) {
          if (sql.includes("o.id = $2")) {
            const order = data.orders.find((candidate) => candidate.id === values[1]);
            return {
              rows: order ? [{
                id: order.id,
                customerId: order.customerId,
                customerName: customerName(orgId, order.customerId),
                status: order.status,
                placedAt: order.placedAt,
              }] : [],
            };
          }
          return {
            rows: data.orders.map((order) => ({
              id: order.id,
              customerId: order.customerId,
              customerName: customerName(orgId, order.customerId),
              status: order.status,
              placedAt: order.placedAt,
            })),
          };
        }
        if (sql.includes("FROM order_items i")) {
          return {
            rows: data.orderItems
              .filter((item) => item.orderId === values[1])
              .map((item) => {
                const product = data.products.find((candidate) => candidate.id === item.productId);
                return {
                  lineNumber: item.lineNumber,
                  productId: product?.id,
                  sku: product?.sku,
                  productName: product?.name,
                  quantity: item.quantity,
                  unitPrice: item.unitPrice,
                };
              }),
          };
        }
        return { rows: [] };
      },
    };
  }

  return { calls, companies, customerName, clientFor, dataFor };
});

vi.mock("../../../src/tenant-router.ts", () => ({
  withTenantDatabase: async (
    _env: unknown,
    tenant: { orgId: string },
    run: (client: unknown) => Promise<unknown>,
  ) => run(fakeDb.clientFor(tenant.orgId)),
}));

const orderA = "11111111-1111-4111-8111-111111111111";
const orderB = "22222222-2222-4222-8222-222222222222";
const customerA = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const customerB = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const productA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const productB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function tenant(orgId: string, userId: string, role: "member" | "admin" = "member"): TenantContext {
  return Object.freeze({
    orgId,
    orgName: `Company ${orgId}`,
    userId,
    role,
    tier: "shared",
    plan: "shared",
    databaseMode: "shared",
    databaseBindingName: "SHARED_DB",
  });
}

const userA = tenant("org-a", "user-a");
const userB = tenant("org-b", "user-b");

beforeAll(async () => {
  for (const [, sql] of Object.entries(authMigrations).sort(([left], [right]) => left.localeCompare(right))) {
    // Drizzle separates statements with this marker; run them one at a time so
    // D1 never has to guess where a statement ends.
    for (const statement of sql.split(/^--> statement-breakpoint\s*$/m).map((part) => part.trim()).filter(Boolean)) {
      await env.AUTH_DB.prepare(statement).run();
    }
  }
});

beforeEach(() => {
  fakeDb.calls.length = 0;
  fakeDb.companies.clear();

  const companyA = fakeDb.dataFor("org-a");
  companyA.customers = [{ id: customerA, name: "Alpha Customer", email: "alpha@example.test", city: "Lahore" }];
  companyA.products = [{ id: productA, sku: "A-1", name: "Widget A", description: "A widget", unitPrice: 10 }];
  companyA.orders = [{ id: orderA, customerId: customerA, status: "pending", placedAt: "2026-01-10T00:00:00.000Z" }];
  companyA.orderItems = [{ orderId: orderA, lineNumber: 1, productId: productA, quantity: 2, unitPrice: 10 }];

  const companyB = fakeDb.dataFor("org-b");
  companyB.customers = [{ id: customerB, name: "Beta Customer", email: "beta@example.test", city: "Karachi" }];
  companyB.products = [{ id: productB, sku: "B-1", name: "Widget B", description: "B widget", unitPrice: 20 }];
  companyB.orders = [{ id: orderB, customerId: customerB, status: "pending", placedAt: "2026-02-10T00:00:00.000Z" }];
  companyB.orderItems = [{ orderId: orderB, lineNumber: 1, productId: productB, quantity: 1, unitPrice: 20 }];
});

function parseMcpBody(text: string, contentType: string): Record<string, any> | undefined {
  if (!text) return undefined;
  if (contentType.includes("text/event-stream")) {
    const data = text
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean)
      .join("\n");
    return data ? JSON.parse(data) : undefined;
  }
  return JSON.parse(text);
}

async function rpc(user: TenantContext, message: Record<string, unknown>) {
  const context = createExecutionContext();
  const handler = createMcpHandler(
    () => createSalesMcpServer(user, env as unknown as Env, context),
    { route: "/mcp" },
  );
  const method = String(message.method);
  const params = {
    ...(message.params as Record<string, unknown> | undefined),
    _meta: {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {},
      "io.modelcontextprotocol/clientInfo": { name: "vitest-client", version: "1.0.0" },
      ...((message.params as Record<string, unknown> | undefined)?._meta as Record<string, unknown> | undefined),
    },
  };
  const headers: Record<string, string> = {
    host: "localhost",
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": "2026-07-28",
    "mcp-method": method,
  };
  const routingName = method === "tools/call" ? params.name : method === "resources/read" ? params.uri : undefined;
  if (typeof routingName === "string") headers["mcp-name"] = routingName;

  const response = await handler(new Request("http://localhost/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ ...message, params }),
  }), env as unknown as Env, context);
  const body = parseMcpBody(await response.text(), response.headers.get("content-type") ?? "");
  await waitOnExecutionContext(context);
  return { status: response.status, body };
}

async function callTool(user: TenantContext, name: string, args: Record<string, unknown> = {}, requestState?: string) {
  const { body } = await rpc(user, {
    jsonrpc: "2.0",
    id: crypto.randomUUID(),
    method: "tools/call",
    params: { name, arguments: args, ...(requestState ? { requestState } : {}) },
  });
  return body?.result as {
    content: { type: string; text: string }[];
    structuredContent?: Record<string, any>;
    isError?: boolean;
    resultType?: string;
    requestState?: string;
    _meta?: Record<string, any>;
  };
}

describe("MCP server with two signed-in users", () => {
  test("lists the sales tools and serves the widget resources", async () => {
    const tools = await rpc(userA, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    const names = (tools.body?.result?.tools ?? []).map((tool: { name: string }) => tool.name);
    expect(names).toEqual(expect.arrayContaining([
      "getActiveCompany", "list_customers", "list_orders", "get_order",
      "add_to_draft", "view_draft", "create_order", "get_report_status",
    ]));

    const resource = await rpc(userA, {
      jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri: widgetUris.dataTable },
    });
    expect(resource.body?.result?.contents?.[0]?.mimeType).toContain("text/html");
    expect(resource.body?.result?.contents?.[0]?.text).toContain("<!doctype html>");
  });

  test("each user reads only their own company's customers, products and orders", async () => {
    const customersA = await callTool(userA, "list_customers");
    expect(customersA.isError).not.toBe(true);
    expect(customersA.structuredContent?.customers?.map((customer: Row) => customer.name)).toEqual(["Alpha Customer"]);

    const customersB = await callTool(userB, "list_customers");
    expect(customersB.structuredContent?.customers?.map((customer: Row) => customer.name)).toEqual(["Beta Customer"]);

    const ordersA = await callTool(userA, "list_orders");
    expect(ordersA.structuredContent?.orders?.map((order: Row) => order.id)).toEqual([orderA]);
    expect(ordersA.structuredContent?.orders?.[0]?.customerName).toBe("Alpha Customer");

    const ordersB = await callTool(userB, "list_orders");
    expect(ordersB.structuredContent?.orders?.map((order: Row) => order.id)).toEqual([orderB]);

    expect(fakeDb.calls.every((call) => call.orgId === "org-a" || call.orgId === "org-b")).toBe(true);
  });

  test("one user cannot read the other user's order by its ID", async () => {
    const own = await callTool(userA, "get_order", { id: orderA });
    expect(own.isError).not.toBe(true);
    expect(own.structuredContent?.order?.id).toBe(orderA);
    expect(own.structuredContent?.order?.items?.length).toBe(1);

    const foreign = await callTool(userA, "get_order", { id: orderB });
    expect(foreign.isError).toBe(true);
    expect(foreign.content[0]?.text).toContain("Order was not found");
    expect(JSON.stringify(foreign)).not.toContain("Beta Customer");
  });

  test("a tool argument cannot retarget the resolved company", async () => {
    const rejected = await callTool(userA, "list_orders", { orgId: "org-b" });
    expect(rejected.isError).toBe(true);
    expect(fakeDb.calls).toEqual([]);
  });

  test("drafts are private to each user in the same company namespace", async () => {
    const added = await callTool(userA, "add_to_draft", { productId: productA, quantity: 2 });
    expect(added.isError).not.toBe(true);

    const draftA = await callTool(userA, "view_draft");
    expect(draftA.structuredContent?.draft?.items).toEqual([{ productId: productA, quantity: 2 }]);

    const draftB = await callTool(userB, "view_draft");
    expect(draftB.structuredContent?.draft).toBeNull();
  });

  test("write rate limits are per user: one user's limit does not block the other", async () => {
    const rateLimitedUser = tenant("org-rate-limit", "user-rate-limited");
    const otherUser = tenant("org-rate-limit", "user-other");
    for (let index = 0; index < 20; index += 1) {
      const allowed = await callTool(rateLimitedUser, "add_to_draft", { productId: productA, quantity: 1 });
      expect(allowed.isError).not.toBe(true);
    }
    const limited = await callTool(rateLimitedUser, "add_to_draft", { productId: productA, quantity: 1 });
    expect(limited.isError).toBe(true);
    expect(limited.content[0]?.text).toContain("RATE_LIMITED");

    const stillAllowed = await callTool(otherUser, "add_to_draft", { productId: productB, quantity: 1 });
    expect(stillAllowed.isError).not.toBe(true);
  });

  test("sales summary returns an empty summary for 0 orders and a row after 1 order", async () => {
    const newUser = tenant("org-new", "user-new");

    const empty = await callTool(newUser, "get_sales_summary", { groupBy: "month" });
    expect(empty.isError).not.toBe(true);
    expect(empty.structuredContent?.summaries).toEqual([]);

    const data = fakeDb.dataFor("org-new");
    data.customers = [{ id: "customer-new", name: "New Customer", email: "new@example.test", city: "Lahore" }];
    data.products = [{ id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", sku: "N-1", name: "Widget N", description: "N widget", unitPrice: 5 }];
    data.orders = [{ id: "33333333-3333-4333-8333-333333333333", customerId: "customer-new", status: "pending", placedAt: "2026-03-10T00:00:00.000Z" }];
    data.orderItems = [{ orderId: "33333333-3333-4333-8333-333333333333", lineNumber: 1, productId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", quantity: 2, unitPrice: 5 }];

    const after = await callTool(newUser, "get_sales_summary", { groupBy: "month" });
    expect(after.isError).not.toBe(true);
    expect(after.structuredContent?.summaries).toEqual([
      { period: "2026-03-01", entityId: null, entityName: null, revenue: 10, orderCount: 1 },
    ]);
  });

  test("a no-elicitation client receives requestState and confirms clear_draft on the second call", async () => {
    const added = await callTool(userA, "add_to_draft", { productId: productA, quantity: 1 });
    expect(added.isError).not.toBe(true);

    const first = await callTool(userA, "clear_draft");
    expect(first.resultType).toBe("input_required");
    expect(typeof first.requestState).toBe("string");
    expect(first.requestState?.length).toBeGreaterThan(0);

    const second = await callTool(userA, "clear_draft", { confirmation: "CLEAR" }, first.requestState);
    expect(second.isError).not.toBe(true);
    expect(second.structuredContent?.cleared).toBe(true);

    const draft = await callTool(userA, "view_draft");
    expect(draft.structuredContent?.draft).toBeNull();
  });

  test("open_order_form attaches the order form widget and its resource is readable", async () => {
    const opened = await callTool(userA, "open_order_form");
    expect(opened.isError).not.toBe(true);
    expect(opened._meta?.["ui/resourceUri"] ?? opened._meta?.ui?.resourceUri).toBe(widgetUris.orderForm);

    const resource = await rpc(userA, {
      jsonrpc: "2.0", id: 99, method: "resources/read", params: { uri: widgetUris.orderForm },
    });
    expect(resource.body?.result?.contents?.[0]?.mimeType).toContain("text/html");
    expect(resource.body?.result?.contents?.[0]?.text).toContain("New order");
  });

  test("a no-elicitation client creates an order in two MCP calls without any elicitation request", async () => {
    const args = { customerId: customerA, items: [{ productId: productA, quantity: 2 }] };

    const first = await callTool(userA, "create_order", args);
    expect(first.resultType).toBe("input_required");
    expect(typeof first.requestState).toBe("string");
    expect(first.requestState?.length).toBeGreaterThan(0);
    expect(JSON.stringify(first)).not.toContain("elicitation/create");

    const second = await callTool(userA, "create_order", { ...args, confirmation: "CREATE" }, first.requestState);
    expect(second.isError).not.toBe(true);
    expect(second.structuredContent?.order?.status).toBe("pending");
    expect(second.structuredContent?.order?.customerId).toBe(customerA);
  });

  test("echoing requestState without the phrase re-asks with requestState, never elicitation", async () => {
    const args = { customerId: customerA, items: [{ productId: productA, quantity: 1 }] };
    const first = await callTool(userA, "create_order", args);
    expect(first.resultType).toBe("input_required");

    const second = await callTool(userA, "create_order", args, first.requestState);
    expect(second.resultType).toBe("input_required");
    expect(typeof second.requestState).toBe("string");
    expect(JSON.stringify(second)).not.toContain("elicitation/create");
    expect(fakeDb.calls.some((call) => /INSERT INTO orders/i.test(call.sql))).toBe(false);
  });

  test("every eval prompt names a served tool and records its real widget", async () => {
    const listed = await rpc(userA, { jsonrpc: "2.0", id: 500, method: "tools/list", params: {} });
    const tools = new Map(listed.body?.result?.tools?.map((tool: { name: string }) => [tool.name, tool]));
    const widgetKey = (tool: any): string | null => {
      const uri = tool?._meta?.ui?.resourceUri ?? tool?._meta?.["ui/resourceUri"];
      return uri ? String(uri).split("/").pop()!.split("-")[0] : null;
    };
    const problems: string[] = [];
    for (const prompt of evalSet.prompts) {
      const { expected } = prompt;
      if (expected.tool === "$any") continue;
      const tool = tools.get(expected.tool);
      if (!tool) {
        problems.push(`${prompt.id}: ${expected.tool} is not registered`);
        continue;
      }
      const actual = widgetKey(tool);
      const wanted = expected.widget ?? null;
      if (wanted !== actual) {
        problems.push(`${prompt.id}: expected widget ${wanted ?? "none"}, but ${expected.tool} declares ${actual ?? "none"}`);
      }
    }
    expect(problems).toEqual([]);
  });
});
