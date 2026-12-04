import { requireMcpAuth } from "@better-auth/mcp";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { createAuth, personalCompanySlug, type AuthEnv } from "./auth";
import { logMcpAuthentication, withOAuthDiagnostics } from "./auth-logging";
import { consentPage, selectCompanyPage, signInPage } from "./auth-pages";
import { withTenant, type QueryClient } from "./db";
import {
  createOrderForTenant,
  createOrderInput,
  CreateOrderValidationError,
} from "./db/create-order";
import {
  buildListOrdersQuery,
  buildSalesSummaryQuery,
  encodeOrderCursor,
  listOrdersInput,
  salesSummaryInput,
} from "./db/sales-queries";

type Env = AuthEnv & { HYPERDRIVE: Hyperdrive };
type Identity = { userId: string; organizationId: string; role: "member" | "admin" };
type Output = Record<string, unknown>;

const salesTableNames = ["customers", "products", "orders", "order_items"] as const;
const emptyInput = z.object({}).strict();
const pageInput = z.object({
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().min(0).max(10_000).optional(),
}).strict();
const orderInput = z.object({ id: z.string().uuid() }).strict();
const schemaInput = z.object({ table: z.enum(salesTableNames).optional() }).strict();
const outputSchema = z.record(z.string(), z.unknown());
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true } as const;
const writeAction = { readOnlyHint: false, destructiveHint: false, idempotentHint: false } as const;

function result(output: Output) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(output, null, 2) }],
    structuredContent: output,
  };
}

function failure(message: string) {
  return {
    ...result({ error: message }),
    isError: true,
  };
}

async function inCompany<T>(identity: Identity, env: Env, run: (client: QueryClient) => Promise<T>): Promise<T> {
  return withTenant(env.HYPERDRIVE.connectionString, identity.organizationId, run);
}

function registerSalesTools(server: McpServer, identity: Identity, env: Env): void {
  server.registerTool("list_customers", {
    title: "List customers",
    description: "List customers in the selected company. Use limit and offset to page through results.",
    inputSchema: pageInput,
    outputSchema,
    annotations: readOnly,
  }, async ({ limit, offset }) => {
    const pageSize = limit ?? 20;
    const pageOffset = offset ?? 0;
    try {
      const rows = await inCompany(identity, env, async (client) => {
        const query = await client.query(
          `SELECT id, name, email, city, created_at AS "createdAt"
           FROM customers WHERE org_id = $1
           ORDER BY name, id LIMIT $2 OFFSET $3`,
          [identity.organizationId, pageSize, pageOffset],
        );
        return query.rows;
      });
      return result({ customers: rows, limit: pageSize, offset: pageOffset });
    } catch {
      return failure("Could not read customers. Retry the request.");
    }
  });

  server.registerTool("list_products", {
    title: "List products",
    description: "List products in the selected company, including SKU and current catalog price. Use limit and offset to page.",
    inputSchema: pageInput,
    outputSchema,
    annotations: readOnly,
  }, async ({ limit, offset }) => {
    const pageSize = limit ?? 20;
    const pageOffset = offset ?? 0;
    try {
      const rows = await inCompany(identity, env, async (client) => {
        const query = await client.query(
          `SELECT id, sku, name, unit_price AS "unitPrice", created_at AS "createdAt"
           FROM products WHERE org_id = $1
           ORDER BY name, id LIMIT $2 OFFSET $3`,
          [identity.organizationId, pageSize, pageOffset],
        );
        return query.rows.map((row) => ({ ...row, unitPrice: Number(row.unitPrice) }));
      });
      return result({ products: rows, limit: pageSize, offset: pageOffset });
    } catch {
      return failure("Could not read products. Retry the request.");
    }
  });

  server.registerTool("list_orders", {
    title: "List orders",
    description: "List selected-company orders by date with optional inclusive date bounds, customer or product filters. Continue with the returned cursor; do not use offsets.",
    inputSchema: listOrdersInput,
    outputSchema,
    annotations: readOnly,
  }, async (input) => {
    const pageSize = input.limit ?? 20;
    try {
      const rows = await inCompany(identity, env, async (client) => {
        const built = buildListOrdersQuery(identity.organizationId, input);
        const query = await client.query(built.text, built.values);
        return query.rows;
      });
      const hasMore = rows.length > pageSize;
      const orders = hasMore ? rows.slice(0, pageSize) : rows;
      const last = orders.at(-1) as { id: string; placedAt: string } | undefined;
      return result({
        orders,
        limit: pageSize,
        nextCursor: hasMore && last ? encodeOrderCursor({ id: last.id, placedAt: last.placedAt }) : null,
      });
    } catch {
      return failure("Could not read orders. Retry the request.");
    }
  });

  server.registerTool("get_sales_summary", {
    title: "Summarize sales",
    description: "Summarize the selected company's sales by month, product or customer, optionally bounded by inclusive timestamps. Returns revenue and distinct order counts.",
    inputSchema: salesSummaryInput,
    outputSchema,
    annotations: readOnly,
  }, async (input) => {
    try {
      const rows = await inCompany(identity, env, async (client) => {
        const built = buildSalesSummaryQuery(identity.organizationId, input);
        const query = await client.query(built.text, built.values);
        return query.rows.map((row) => ({ ...row, revenue: Number(row.revenue) }));
      });
      return result({ groupBy: input.groupBy, summaries: rows });
    } catch {
      return failure("Could not summarize sales. Retry the request.");
    }
  });

  server.registerTool("create_order", {
    title: "Create an order",
    description: "Create a pending order for a customer in the selected company. Provide product IDs and positive quantities; prices are read from the current catalog. The order and all lines are saved together.",
    inputSchema: createOrderInput,
    outputSchema,
    annotations: writeAction,
  }, async (input) => {
    const parsed = createOrderInput.safeParse(input);
    if (!parsed.success) {
      const details = parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`);
      return failure(`Invalid order: ${details.join("; ")}`);
    }
    try {
      const created = await inCompany(identity, env, (client) =>
        createOrderForTenant(client, identity.organizationId, parsed.data),
      );
      return result(created);
    } catch (error) {
      if (error instanceof CreateOrderValidationError) return failure(error.message);
      return failure("Could not create the order. No changes were saved; check the details and retry.");
    }
  });

  server.registerTool("get_order", {
    title: "Get an order",
    description: "Read one order by UUID, including its customer, line items, sale-time prices and total, from the selected company.",
    inputSchema: orderInput,
    outputSchema,
    annotations: readOnly,
  }, async ({ id }) => {
    try {
      const output = await inCompany(identity, env, async (client) => {
        const orderResult = await client.query(
          `SELECT o.id, o.customer_id AS "customerId", c.name AS "customerName",
                  o.status, o.placed_at AS "placedAt"
           FROM orders o
           JOIN customers c ON c.org_id = o.org_id AND c.id = o.customer_id
           WHERE o.org_id = $1 AND o.id = $2 LIMIT 1`,
          [identity.organizationId, id],
        );
        const order = orderResult.rows[0];
        if (!order) return undefined;

        const itemResult = await client.query(
          `SELECT i.line_number AS "lineNumber", p.id AS "productId", p.sku,
                  p.name AS "productName", i.quantity, i.unit_price AS "unitPrice"
           FROM order_items i
           JOIN products p ON p.org_id = i.org_id AND p.id = i.product_id
           WHERE i.org_id = $1 AND i.order_id = $2
           ORDER BY i.line_number`,
          [identity.organizationId, id],
        );
        const items = itemResult.rows.map((item) => ({ ...item, unitPrice: Number(item.unitPrice) }));
        const total = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
        return { order: { ...order, items, total: Number(total.toFixed(2)) } };
      });
      return output ? result(output) : failure("Order was not found.");
    } catch {
      return failure("Could not read this order. Retry the request.");
    }
  });

  server.registerTool("get_schema", {
    title: "Describe sales schema",
    description: "Inspect columns, nullability, keys, indexes and foreign keys for the fixed Step 06 business tables. Never accepts SQL.",
    inputSchema: schemaInput,
    outputSchema,
    annotations: readOnly,
  }, async ({ table }) => {
    try {
      const columns = await inCompany(identity, env, async (client) => {
        const filter = table ? "AND c.table_name = $1" : "";
        const parameters = table ? [table] : [];
        const query = await client.query(
          `SELECT c.table_name, c.column_name, c.data_type, c.is_nullable,
                  string_agg(DISTINCT tc.constraint_type, ', ' ORDER BY tc.constraint_type) AS constraint_types,
                  min(ccu.table_name) FILTER (WHERE tc.constraint_type = 'FOREIGN KEY') AS references_table
           FROM information_schema.columns c
           LEFT JOIN information_schema.key_column_usage kcu
             ON kcu.table_schema = c.table_schema AND kcu.table_name = c.table_name
            AND kcu.column_name = c.column_name
           LEFT JOIN information_schema.table_constraints tc
             ON tc.constraint_schema = kcu.constraint_schema AND tc.constraint_name = kcu.constraint_name
            AND tc.table_name = kcu.table_name AND tc.constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY', 'UNIQUE')
           LEFT JOIN information_schema.constraint_column_usage ccu
             ON ccu.constraint_schema = tc.constraint_schema AND ccu.constraint_name = tc.constraint_name
            AND tc.constraint_type = 'FOREIGN KEY'
           WHERE c.table_schema = 'public'
             AND c.table_name IN ('customers', 'products', 'orders', 'order_items')
             ${filter}
           GROUP BY c.table_name, c.column_name, c.data_type, c.is_nullable, c.ordinal_position
           ORDER BY c.table_name, c.ordinal_position`,
          parameters,
        );
        return query.rows;
      });
      return result({ tables: columns });
    } catch {
      return failure("Could not inspect the sales schema. Retry the request.");
    }
  });

  server.registerTool("list_company_members", {
    title: "List company members",
    description: "List people in the selected company. Available to current company admins only.",
    inputSchema: emptyInput,
    outputSchema,
    annotations: readOnly,
  }, async () => {
    if (identity.role !== "admin") return failure("Forbidden: this tool requires the company admin role.");
    try {
      const resultSet = await env.AUTH_DB
        .prepare(
          `SELECT member.user_id AS userId, user.name, user.email, member.role, member.created_at AS createdAt
           FROM member JOIN user ON user.id = member.user_id
           WHERE member.organization_id = ?1 ORDER BY user.name LIMIT 100`,
        )
        .bind(identity.organizationId)
        .all<{ userId: string; name: string; email: string; role: string; createdAt: number }>();
      return result({ members: resultSet.results });
    } catch {
      return failure("Could not read company members. Retry the request.");
    }
  });
}

function createSalesMcpServer(identity: Identity, env: Env): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-06", version: "1.0.0" });
  registerSalesTools(server, identity, env);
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
      return withOAuthDiagnostics(request, async () =>
        new Response(consentPage, { headers: { "Content-Type": "text/html; charset=utf-8" } }),
      );
    }
    if (request.method === "GET" && url.pathname === "/select-company") {
      return withOAuthDiagnostics(request, async () =>
        new Response(selectCompanyPage, { headers: { "Content-Type": "text/html; charset=utf-8" } }),
      );
    }
    if (url.pathname !== "/mcp") {
      return withOAuthDiagnostics(request, (authenticatedRequest) => auth.handler(authenticatedRequest));
    }

    let grantedScopeNames: string[] = [];
    let authFailureReason: string | undefined;
    const protectedHandler = requireMcpAuth(
      auth,
      async (authenticatedRequest, claims) => {
        grantedScopeNames = typeof claims.scope === "string" ? claims.scope.split(/\s+/) : [];
        if (typeof claims.sub !== "string") {
          authFailureReason = "user_identity_missing";
          return Response.json({ error: "The access token has no user identity." }, { status: 403 });
        }
        if (typeof claims.reference_id !== "string" || claims.reference_id.length === 0) {
          authFailureReason = "company_reference_missing";
          return Response.json({ error: "The access token has no selected company." }, { status: 403 });
        }
        const membership = await env.AUTH_DB
          .prepare(
            `SELECT member.organization_id, member.role
             FROM member JOIN organization ON organization.id = member.organization_id
             WHERE member.user_id = ?1 AND member.organization_id = ?2 LIMIT 1`,
          )
          .bind(claims.sub, claims.reference_id)
          .first<{ organization_id: string; role: string }>();
        if (!membership) {
          authFailureReason = "company_membership_missing";
          return Response.json({ error: "No current membership exists in the selected company." }, { status: 403 });
        }
        const membershipRoles = membership.role.split(",");
        const role = membershipRoles.includes("admin") || membershipRoles.includes("owner") ? "admin" : "member";
        const identity: Identity = {
          userId: claims.sub,
          organizationId: membership.organization_id,
          role,
        };
        const handler = createMcpHandler(() => createSalesMcpServer(identity, env), { route: "/mcp" });
        return handler(authenticatedRequest, env, ctx);
      },
      {
        resource: `${env.BETTER_AUTH_URL}/mcp`,
        requiredScopes: ["mcp"],
      },
    );
    let response: Response;
    try {
      response = await protectedHandler(request);
    } catch {
      authFailureReason = "authentication_handler_failure";
      response = Response.json({ error: "The MCP request could not be authenticated." }, { status: 500 });
    }
    logMcpAuthentication(request, response, { grantedScopeNames, authFailureReason });
    return response;
  },
} satisfies ExportedHandler<Env>;
