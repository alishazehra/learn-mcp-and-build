import { neon } from "@neondatabase/serverless";
import { and, asc, eq } from "drizzle-orm";
import { requireMcpAuth } from "@better-auth/mcp";
import { createAuth, personalCompanySlug, type AuthEnv } from "./auth";
import { consentPage, signInPage } from "./auth-pages";
import { createDatabase } from "./db";
import { customers, orderItems, orders, products } from "./db/schema";

type Env = AuthEnv & { DATABASE_URL: string };
type Identity = { userId: string; organizationId: string; role: "member" | "admin" };
type JsonRpcId = string | number;
type JsonRpcRequest = { jsonrpc: "2.0"; id?: JsonRpcId; method: string; params?: unknown };
type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

const PROTOCOL_VERSION = "2025-03-26";
const salesTableNames = ["customers", "products", "orders", "order_items"] as const;
type SalesTableName = typeof salesTableNames[number];
type SchemaColumn = {
  table_name: string;
  column_name: string;
  data_type: string;
  is_nullable: "YES" | "NO";
  constraint_types: string | null;
  references_table: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function rpcResult(id: JsonRpcId, result: unknown): Response {
  return Response.json({ jsonrpc: "2.0", id, result }, {
    headers: { "MCP-Protocol-Version": PROTOCOL_VERSION, "Cache-Control": "no-store" },
  });
}

function rpcError(id: JsonRpcId | null, code: number, message: string): Response {
  return Response.json({ jsonrpc: "2.0", id, error: { code, message } }, {
    headers: { "MCP-Protocol-Version": PROTOCOL_VERSION, "Cache-Control": "no-store" },
  });
}

function textResult(text: string, structuredContent?: Record<string, unknown>, isError = false): ToolResult {
  return {
    content: [{ type: "text", text }],
    ...(structuredContent ? { structuredContent } : {}),
    ...(isError ? { isError: true } : {}),
  };
}

function asIdentity(extra: unknown): Identity {
  if (!isRecord(extra)) throw new Error("Authenticated MCP identity is missing.");
  const { userId, organizationId, role } = extra;
  if (typeof userId !== "string" || typeof organizationId !== "string" ||
      (role !== "member" && role !== "admin")) {
    throw new Error("Authenticated MCP identity is invalid.");
  }
  return { userId, organizationId, role };
}

function pagination(args: Record<string, unknown>): { limit: number; offset: number } | string {
  const limit = args.limit === undefined ? 20 : args.limit;
  const offset = args.offset === undefined ? 0 : args.offset;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    return "limit must be a whole number from 1 to 100.";
  }
  if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0 || offset > 10_000) {
    return "offset must be a whole number from 0 to 10,000.";
  }
  return { limit, offset };
}

async function callTool(name: string, args: unknown, identity: Identity, env: Env): Promise<ToolResult> {
  if (!isRecord(args)) return textResult("Tool arguments must be a JSON object.", undefined, true);

  if (name === "list_company_members") {
    if (identity.role !== "admin") {
      return textResult("Forbidden: list_company_members requires the company admin role.", undefined, true);
    }
    const result = await env.AUTH_DB
      .prepare(
        `SELECT member.user_id AS userId, user.name, user.email, member.role, member.created_at AS createdAt
         FROM member
         JOIN user ON user.id = member.user_id
         WHERE member.organization_id = ?1
         ORDER BY user.name
         LIMIT 100`,
      )
      .bind(identity.organizationId)
      .all<{ userId: string; name: string; email: string; role: string; createdAt: number }>();
    const output = { members: result.results.map((member) => ({ ...member })) };
    return textResult(JSON.stringify(output, null, 2), output);
  }

  const db = createDatabase(env.DATABASE_URL);

  if (name === "list_customers") {
    const page = pagination(args);
    if (typeof page === "string") return textResult(page, undefined, true);
    const rows = await db.select({
      id: customers.id,
      name: customers.name,
      email: customers.email,
      city: customers.city,
      createdAt: customers.createdAt,
    }).from(customers)
      .where(eq(customers.organizationId, identity.organizationId))
      .orderBy(asc(customers.name), asc(customers.id))
      .limit(page.limit)
      .offset(page.offset);
    const output = { customers: rows, limit: page.limit, offset: page.offset };
    return textResult(JSON.stringify(output, null, 2), output);
  }

  if (name === "list_products") {
    const page = pagination(args);
    if (typeof page === "string") return textResult(page, undefined, true);
    const rows = await db.select({
      id: products.id,
      sku: products.sku,
      name: products.name,
      unitPrice: products.unitPrice,
      createdAt: products.createdAt,
    }).from(products)
      .where(eq(products.organizationId, identity.organizationId))
      .orderBy(asc(products.name), asc(products.id))
      .limit(page.limit)
      .offset(page.offset);
    const output = { products: rows, limit: page.limit, offset: page.offset };
    return textResult(JSON.stringify(output, null, 2), output);
  }

  if (name === "list_orders") {
    const page = pagination(args);
    if (typeof page === "string") return textResult(page, undefined, true);
    const rows = await db.select({
      id: orders.id,
      customerId: orders.customerId,
      customerName: customers.name,
      status: orders.status,
      placedAt: orders.placedAt,
    }).from(orders)
      .innerJoin(customers, and(
        eq(orders.organizationId, customers.organizationId),
        eq(orders.customerId, customers.id),
      ))
      .where(eq(orders.organizationId, identity.organizationId))
      .orderBy(asc(orders.placedAt), asc(orders.id))
      .limit(page.limit)
      .offset(page.offset);
    const output = { orders: rows, limit: page.limit, offset: page.offset };
    return textResult(JSON.stringify(output, null, 2), output);
  }

  if (name === "get_order") {
    if (!isUuid(args.id)) return textResult("id must be a valid order UUID.", undefined, true);
    const [order] = await db.select({
      id: orders.id,
      customerId: orders.customerId,
      customerName: customers.name,
      status: orders.status,
      placedAt: orders.placedAt,
    }).from(orders)
      .innerJoin(customers, and(
        eq(orders.organizationId, customers.organizationId),
        eq(orders.customerId, customers.id),
      ))
      .where(and(eq(orders.organizationId, identity.organizationId), eq(orders.id, args.id)))
      .limit(1);
    if (!order) return textResult(`Order ${args.id} was not found. Use list_orders to find an order ID.`, undefined, true);

    const items = await db.select({
      lineNumber: orderItems.lineNumber,
      productId: products.id,
      sku: products.sku,
      productName: products.name,
      quantity: orderItems.quantity,
      unitPrice: orderItems.unitPrice,
    }).from(orderItems)
      .innerJoin(products, and(
        eq(orderItems.organizationId, products.organizationId),
        eq(orderItems.productId, products.id),
      ))
      .where(and(
        eq(orderItems.organizationId, identity.organizationId),
        eq(orderItems.orderId, args.id),
      ))
      .orderBy(asc(orderItems.lineNumber));
    const total = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
    const output = { order: { ...order, items, total: Number(total.toFixed(2)) } };
    return textResult(JSON.stringify(output, null, 2), output);
  }

  if (name === "get_schema") {
    const requestedTable = args.table;
    if (requestedTable !== undefined &&
        (typeof requestedTable !== "string" || !salesTableNames.includes(requestedTable as SalesTableName))) {
      return textResult(`table must be one of: ${salesTableNames.join(", ")}.`, undefined, true);
    }
    const filter = requestedTable === undefined ? "" : "AND c.table_name = $1";
    const parameters = requestedTable === undefined ? [] : [requestedTable];
    const schemaQuery = neon(env.DATABASE_URL);
    const columns = await schemaQuery.query(
      `SELECT c.table_name, c.column_name, c.data_type, c.is_nullable,
              string_agg(DISTINCT tc.constraint_type, ', ' ORDER BY tc.constraint_type) AS constraint_types,
              min(ccu.table_name) FILTER (WHERE tc.constraint_type = 'FOREIGN KEY') AS references_table
       FROM information_schema.columns AS c
       LEFT JOIN information_schema.key_column_usage AS kcu
         ON kcu.table_schema = c.table_schema
        AND kcu.table_name = c.table_name
        AND kcu.column_name = c.column_name
       LEFT JOIN information_schema.table_constraints AS tc
         ON tc.constraint_schema = kcu.constraint_schema
        AND tc.constraint_name = kcu.constraint_name
        AND tc.table_name = kcu.table_name
        AND tc.constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY', 'UNIQUE')
       LEFT JOIN information_schema.constraint_column_usage AS ccu
         ON ccu.constraint_schema = tc.constraint_schema
        AND ccu.constraint_name = tc.constraint_name
        AND tc.constraint_type = 'FOREIGN KEY'
       WHERE c.table_schema = 'public'
         AND c.table_name IN ('customers', 'products', 'orders', 'order_items')
         ${filter}
       GROUP BY c.table_name, c.column_name, c.data_type, c.is_nullable, c.ordinal_position
       ORDER BY c.table_name, c.ordinal_position`,
      parameters,
    ) as SchemaColumn[];
    const output = { tables: columns };
    return textResult(JSON.stringify(output, null, 2), output);
  }

  return textResult(`Unknown tool: ${name}`, undefined, true);
}

function toolDefinitions() {
  const paginationProperties = {
    limit: { type: "integer", minimum: 1, maximum: 100, default: 20, description: "Maximum rows to return; defaults to 20." },
    offset: { type: "integer", minimum: 0, maximum: 10000, default: 0, description: "Number of rows to skip; use with limit for pagination." },
  };
  const paginationAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true };
  return [
    {
      name: "list_customers",
      title: "List customers",
      description: "List customers in the authenticated user's company. Returns IDs, names, email addresses, cities and creation times. Use limit and offset to page through results.",
      inputSchema: { type: "object", properties: paginationProperties },
      annotations: paginationAnnotations,
    },
    {
      name: "list_products",
      title: "List products",
      description: "List products in the authenticated user's company, including SKU and current catalog price. Use limit and offset to page through results.",
      inputSchema: { type: "object", properties: paginationProperties },
      annotations: paginationAnnotations,
    },
    {
      name: "list_orders",
      title: "List orders",
      description: "List orders in the authenticated user's company with customer names, status and date. Use limit and offset to page through results, then call get_order for line items and totals.",
      inputSchema: { type: "object", properties: paginationProperties },
      annotations: paginationAnnotations,
    },
    {
      name: "get_order",
      title: "Get an order",
      description: "Read one order by UUID, including its customer, line items, sale-time unit prices and computed total. The order must belong to the authenticated user's company.",
      inputSchema: { type: "object", properties: { id: { type: "string", format: "uuid", description: "Order UUID returned by list_orders." } }, required: ["id"] },
      annotations: paginationAnnotations,
    },
    {
      name: "get_schema",
      title: "Describe sales schema",
      description: "Inspect columns, data types, nullability, primary keys, unique constraints and foreign key references for the fixed sales tables. Never accepts arbitrary SQL.",
      inputSchema: { type: "object", properties: {
        table: { type: "string", enum: salesTableNames, description: "Optional table to inspect. Omit to inspect all four sales tables." },
      } },
      annotations: paginationAnnotations,
    },
    {
      name: "list_company_members",
      title: "List company members",
      description: "List people in the authenticated user's company. Available to company admins only; company identity comes from the verified access token.",
      inputSchema: { type: "object", properties: {} },
      annotations: paginationAnnotations,
    },
  ];
}

async function dispatchMcp(request: Request, identity: Identity, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  }
  if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    return new Response("Content-Type must be application/json", { status: 415 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return rpcError(null, -32700, "Parse error");
  }
  if (!isRecord(body) || body.jsonrpc !== "2.0" || typeof body.method !== "string" ||
      (body.id !== undefined && typeof body.id !== "string" && typeof body.id !== "number")) {
    return rpcError(null, -32600, "Invalid Request");
  }
  const rpc = body as JsonRpcRequest;
  const hasId = Object.prototype.hasOwnProperty.call(body, "id");
  if (!hasId) return new Response(null, { status: 202 });
  const id = rpc.id as JsonRpcId;
  const params = isRecord(rpc.params) ? rpc.params : {};

  try {
    if (rpc.method === "initialize") {
      return rpcResult(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "learn-mcp-step-06", version: "1.0.0" },
      });
    }
    if (rpc.method === "ping") return rpcResult(id, {});
    if (rpc.method === "tools/list") return rpcResult(id, { tools: toolDefinitions() });
    if (rpc.method === "tools/call") {
      if (typeof params.name !== "string") return rpcError(id, -32602, "tools/call requires a tool name.");
      return rpcResult(id, await callTool(params.name, params.arguments ?? {}, identity, env));
    }
    return rpcError(id, -32601, `Method not found: ${rpc.method}`);
  } catch (error) {
    return rpcError(id, -32603, error instanceof Error ? error.message : "Internal error");
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const auth = createAuth(env);

    if (request.method === "GET" && url.pathname === "/sign-in") {
      return new Response(signInPage, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (request.method === "GET" && url.pathname === "/consent") {
      return new Response(consentPage, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (url.pathname !== "/mcp") return auth.handler(request);

    const protectedHandler = requireMcpAuth(
      auth,
      async (authenticatedRequest, claims) => {
        if (typeof claims.sub !== "string") {
          return Response.json({ error: "The access token has no user identity." }, { status: 403 });
        }
        const userId = claims.sub;
        const membership = await env.AUTH_DB
          .prepare(
            `SELECT member.organization_id, member.role
             FROM member
             JOIN organization ON organization.id = member.organization_id
             WHERE member.user_id = ?1 AND organization.slug = ?2
             LIMIT 1`,
          )
          .bind(userId, personalCompanySlug(userId))
          .first<{ organization_id: string; role: string }>();
        if (!membership) {
          return Response.json({ error: "No personal company membership was found." }, { status: 403 });
        }
        const membershipRoles = membership.role.split(",");
        const role = membershipRoles.includes("admin") || membershipRoles.includes("owner") ? "admin" : "member";
        const identity: Identity = { userId, organizationId: membership.organization_id, role };
        return dispatchMcp(authenticatedRequest, identity, env);
      },
      { resource: `${env.BETTER_AUTH_URL}/mcp` },
    );
    return protectedHandler(request);
  },
} satisfies ExportedHandler<Env>;
