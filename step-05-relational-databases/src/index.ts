import { neon } from "@neondatabase/serverless";
import { and, asc, eq } from "drizzle-orm";
import { requireMcpAuth } from "@better-auth/mcp";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { createAuth, MCP_RESOURCE, type AuthEnv } from "./auth";
import { consentPage, selectCompanyPage, signInPage } from "./auth-pages";
import { createDatabase } from "./db";
import { customers, orderItems, orders, products } from "./db/schema";
import { isUuid, orderIdSchema } from "./order-id";
import { businessQuestionInputSchema, compareQuestion, questionSchema, runQuestionQuery, schemaDescription, toolReadOnlyAnnotations } from "./sales-queries";

type Env = AuthEnv & { DATABASE_URL: string };
type Identity = { userId: string; organizationId: string; role: "member" | "admin" };
type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

const salesTableNames = ["flat_sales", "customers", "categories", "products", "orders", "order_items"] as const;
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

function textResult(text: string, structuredContent?: Record<string, unknown>, isError = false): ToolResult {
  return {
    content: [{ type: "text", text }],
    ...(structuredContent ? { structuredContent } : {}),
    ...(isError ? { isError: true } : {}),
  };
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
  const sql = neon(env.DATABASE_URL);

  if (name === "describe_schema") {
    const output = { tables: schemaDescription };
    return textResult(JSON.stringify(output, null, 2), output);
  }

  if (name === "answer_business_question" || name === "compare_designs") {
    const parsed = businessQuestionInputSchema.safeParse(args);
    if (!parsed.success) return textResult(`Provide only question, using one of: ${questionSchema.options.join(", ")}.`, undefined, true);
    const question = parsed.data.question;
    if (name === "answer_business_question") {
      const normalizedRows = await runQuestionQuery(sql.query.bind(sql), question, identity.organizationId, "normalized");
      const output = { question, rows: normalizedRows };
      return textResult(JSON.stringify(output, null, 2), output);
    }
    const compared = await compareQuestion(sql.query.bind(sql), question, identity.organizationId);
    const output = {
      ...compared,
      note: compared.equal
        ? question === "largest_orders"
          ? "Customer and total results match; the order IDs differ because the flat design uses spreadsheet IDs and the normalized design uses tenant-scoped UUIDs."
          : "Both designs return the same result for this question."
        : question === "revenue_by_city"
          ? "The flat spreadsheet assigns each sale to the city recorded on that row. The normalized design uses the customer's latest city, so the inconsistent Amara rows are consolidated under one city."
          : "The same business question returned different values. Compare the two result sets; the flat design retains repeated customer or product facts while the normalized design stores those facts once.",
    };
    return textResult(JSON.stringify(output, null, 2), output);
  }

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
       WHERE ((c.table_schema = 'public'
         AND c.table_name IN ('customers', 'categories', 'products', 'orders', 'order_items'))
          OR (c.table_schema = 'staging' AND c.table_name = 'flat_sales'))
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

function createSalesMcpServer(identity: Identity, env: Env): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-05", version: "1.0.0" });
  const emptyInput = z.object({}).strict();
  const pageInput = z.object({
    limit: z.number().int().min(1).max(100).optional(),
    offset: z.number().int().min(0).max(10_000).optional(),
  }).strict();
  const structuredObjectOutput = z.record(z.string(), z.unknown());

  server.registerTool("describe_schema", {
    title: "Describe sales schema",
    description: "Describe the fixed staging and normalized sales tables, their tenant keys, and relationships. This returns schema metadata only.",
    inputSchema: emptyInput,
    outputSchema: structuredObjectOutput,
    annotations: toolReadOnlyAnnotations,
  }, (args) => callTool("describe_schema", args, identity, env));

  server.registerTool("answer_business_question", {
    title: "Answer a business question",
    description: "Answer one of the ten fixed business questions from the authenticated user's company. Never accepts SQL or company identifiers.",
    inputSchema: businessQuestionInputSchema,
    outputSchema: structuredObjectOutput,
    annotations: toolReadOnlyAnnotations,
  }, (args) => callTool("answer_business_question", args, identity, env));

  server.registerTool("compare_designs", {
    title: "Compare flat and normalized designs",
    description: "Run the same named business question over the original flat sales data and normalized tables for the authenticated user's company.",
    inputSchema: businessQuestionInputSchema,
    outputSchema: structuredObjectOutput,
    annotations: toolReadOnlyAnnotations,
  }, (args) => callTool("compare_designs", args, identity, env));

  const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true } as const;
  server.registerTool("list_customers", {
    title: "List customers",
    description: "List customers in the authenticated user's company. Use limit and offset to page through results.",
    inputSchema: pageInput,
    outputSchema: structuredObjectOutput,
    annotations: readOnly,
  }, (args) => callTool("list_customers", args, identity, env));
  server.registerTool("list_products", {
    title: "List products",
    description: "List products in the authenticated user's company, including SKU and current catalog price. Use limit and offset to page through results.",
    inputSchema: pageInput,
    outputSchema: structuredObjectOutput,
    annotations: readOnly,
  }, (args) => callTool("list_products", args, identity, env));
  server.registerTool("list_orders", {
    title: "List orders",
    description: "List orders in the authenticated user's company with customer names, status and date. Use limit and offset to page through results, then call get_order for line items and totals.",
    inputSchema: pageInput,
    outputSchema: structuredObjectOutput,
    annotations: readOnly,
  }, (args) => callTool("list_orders", args, identity, env));
  server.registerTool("get_order", {
    title: "Get an order",
    description: "Read one order by UUID, including its customer, line items, sale-time unit prices and computed total. The order must belong to the authenticated user's company.",
    inputSchema: z.object({ id: orderIdSchema }).strict(),
    outputSchema: structuredObjectOutput,
    annotations: readOnly,
  }, (args) => callTool("get_order", args, identity, env));
  server.registerTool("get_schema", {
    title: "Describe sales schema",
    description: "Inspect columns, data types, nullability, primary keys, unique constraints and foreign key references for the fixed sales tables. Never accepts arbitrary SQL.",
    inputSchema: z.object({ table: z.enum(salesTableNames).optional() }).strict(),
    outputSchema: structuredObjectOutput,
    annotations: readOnly,
  }, (args) => callTool("get_schema", args, identity, env));
  server.registerTool("list_company_members", {
    title: "List company members",
    description: "List people in the authenticated user's company. Available to company admins only; company identity comes from the verified access token.",
    inputSchema: emptyInput,
    outputSchema: structuredObjectOutput,
    annotations: readOnly,
  }, (args) => callTool("list_company_members", args, identity, env));
  return server;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const auth = createAuth(env);

    if (request.method === "GET" && url.pathname === "/sign-in") {
      return new Response(signInPage, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (request.method === "GET" && url.pathname === "/consent") {
      return new Response(consentPage, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (request.method === "GET" && url.pathname === "/select-company") {
      return new Response(selectCompanyPage, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (url.pathname !== "/mcp") return auth.handler(request);

    const protectedHandler = requireMcpAuth(
      auth,
      async (authenticatedRequest, claims) => {
        if (typeof claims.sub !== "string") {
          return Response.json({ error: "The access token has no user identity." }, { status: 403 });
        }
        if (typeof claims.reference_id !== "string" || claims.reference_id.length === 0) {
          return Response.json({ error: "The access token has no selected company." }, { status: 403 });
        }
        const userId = claims.sub;
        const membership = await env.AUTH_DB
          .prepare(
            `SELECT member.organization_id, member.role
             FROM member
             JOIN organization ON organization.id = member.organization_id
             WHERE member.user_id = ?1 AND member.organization_id = ?2
             LIMIT 1`,
          )
          .bind(userId, claims.reference_id)
          .first<{ organization_id: string; role: string }>();
        if (!membership) {
          return Response.json({ error: "No current membership exists in the selected company." }, { status: 403 });
        }
        const membershipRoles = membership.role.split(",");
        const role = membershipRoles.includes("admin") || membershipRoles.includes("owner") ? "admin" : "member";
        const identity: Identity = { userId, organizationId: membership.organization_id, role };
        const handler = createMcpHandler(() => createSalesMcpServer(identity, env), { route: "/mcp" });
        return handler(authenticatedRequest, env, ctx);
      },
      { resource: MCP_RESOURCE },
    );
    return protectedHandler(request);
  },
} satisfies ExportedHandler<Env>;
