// Initialize Zod before MCP SDK modules consume its recursive wire schemas.
import { z } from "zod/v4";
import { McpServer } from "@modelcontextprotocol/server";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { createAuth } from "./auth";
import { demoHtml } from "./demo";
import demoClientSource from "./demo-client.js.txt";
import { seedDemoData } from "./demo-seed";
import type { Env } from "./env";
import { createSalesData } from "./sales-data";
import { createToolHandlers } from "./sales-tools";
import { resolveTenant, type TenantIdentity } from "./tenant";
import { TenantRateLimiter } from "./tenant-rate-limiter";

const serverInfo = { name: "stockroom-step-07", version: "1.0.0" };
const paginationInput = z.object({
  limit: z.number().int().min(1).max(100).default(20)
    .describe("Maximum rows to return. Defaults to 20 and cannot exceed 100."),
  offset: z.number().int().min(0).max(10_000).default(0)
    .describe("Number of rows to skip for pagination. Defaults to 0."),
});
const pageOutput = {
  limit: z.number().int().min(1).max(100),
  offset: z.number().int().min(0).max(10_000),
};
const customerOutput = z.object({
  id: z.string().uuid(),
  name: z.string(),
  email: z.string(),
  city: z.string(),
  createdAt: z.string().datetime(),
});
const productOutput = z.object({
  id: z.string().uuid(),
  sku: z.string(),
  name: z.string(),
  unitPrice: z.number(),
  createdAt: z.string().datetime(),
});
const orderOutput = z.object({
  id: z.string().uuid(),
  customerId: z.string().uuid(),
  customerName: z.string(),
  status: z.string(),
  placedAt: z.string().datetime(),
});
const orderItemOutput = z.object({
  lineNumber: z.number().int(),
  productId: z.string().uuid(),
  sku: z.string(),
  productName: z.string(),
  quantity: z.number().int(),
  unitPrice: z.number(),
});
const memberOutput = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.string(),
  createdAt: z.number(),
});
const schemaColumnOutput = z.object({
  table_name: z.string(),
  column_name: z.string(),
  data_type: z.string(),
  is_nullable: z.enum(["YES", "NO"]),
  constraint_types: z.string().nullable(),
  references_table: z.string().nullable(),
});
const salesTableNames = ["customers", "products", "orders", "order_items"] as const;

function logFailure(event: string, error: unknown): void {
  console.error(JSON.stringify({
    event,
    errorType: error instanceof Error ? error.name : "UnknownError",
  }));
}

function rateLimitForTenant(env: Env, identity: TenantIdentity) {
  const parsedLimit = Number(env.RATE_LIMIT_PER_MINUTE);
  const limit = Number.isInteger(parsedLimit) && parsedLimit > 0 && parsedLimit <= 10_000
    ? parsedLimit
    : 120;
  const id = env.TENANT_RATE_LIMITER.idFromName("org:" + identity.organizationId);
  return env.TENANT_RATE_LIMITER.get(id).consume(limit, 60_000, Date.now());
}

function listMembersForTenant(env: Env, organizationId: string) {
  return env.AUTH_DB
    .prepare(
      `SELECT member.user_id AS userId, user.name, user.email, member.role,
              member.created_at AS createdAt
       FROM member
       JOIN user ON user.id = member.user_id
       WHERE member.organization_id = ?1
       ORDER BY user.name
       LIMIT 100`,
    )
    .bind(organizationId)
    .all<{
      userId: string;
      name: string;
      email: string;
      role: string;
      createdAt: number;
    }>()
    .then((result) => result.results);
}

function createServer(env: Env, identity: TenantIdentity): McpServer {
  const server = new McpServer(serverInfo);
  const handlers = createToolHandlers(
    identity,
    createSalesData(env.DATABASE_URL),
    (organizationId) => listMembersForTenant(env, organizationId),
  );

  server.registerTool(
    "list_customers",
    {
      title: "List customers",
      description: "List customers in the authenticated user's company. Use limit and offset to page through results.",
      inputSchema: paginationInput,
      outputSchema: z.object({ customers: z.array(customerOutput), ...pageOutput }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    (args) => handlers.listCustomers(args),
  );

  server.registerTool(
    "list_products",
    {
      title: "List products",
      description: "List products in the authenticated user's company with SKU and current unit price. Use limit and offset to page through results.",
      inputSchema: paginationInput,
      outputSchema: z.object({ products: z.array(productOutput), ...pageOutput }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    (args) => handlers.listProducts(args),
  );

  server.registerTool(
    "list_orders",
    {
      title: "List orders",
      description: "List orders in the authenticated user's company with customer names, status, and placed date. Use get_order for line items and total.",
      inputSchema: paginationInput,
      outputSchema: z.object({ orders: z.array(orderOutput), ...pageOutput }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    (args) => handlers.listOrders(args),
  );

  server.registerTool(
    "get_order",
    {
      title: "Get an order",
      description: "Read one order by UUID, including line items and its total. The order must belong to the authenticated user's company.",
      inputSchema: z.object({
        id: z.string().uuid().describe("Order UUID returned by list_orders."),
      }),
      outputSchema: z.object({
        order: orderOutput.extend({ items: z.array(orderItemOutput), total: z.number() }),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    ({ id }) => handlers.getOrder(id),
  );

  server.registerTool(
    "get_schema",
    {
      title: "Describe sales schema",
      description: "Inspect columns, data types, nullability, and key relationships for the fixed sales tables. Arbitrary SQL is not accepted.",
      inputSchema: z.object({
        table: z.enum(salesTableNames).optional()
          .describe("Optional sales table to inspect. Omit it to inspect all four tables."),
      }),
      outputSchema: z.object({ tables: z.array(schemaColumnOutput) }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    ({ table }) => handlers.getSchema(table),
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description: "List members of the authenticated user's company. Available to company admins only.",
      inputSchema: z.object({}),
      outputSchema: z.object({ members: z.array(memberOutput) }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    () => handlers.listCompanyMembers(),
  );

  return server;
}

function htmlResponse(source: string): Response {
  return new Response(source, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function demoResponse(): Response {
  return htmlResponse(demoHtml);
}

async function consentResponse(request: Request, auth: ReturnType<typeof createAuth>): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const signedKeys = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);
  const signedQuery = new URLSearchParams(
    [...params].filter(([key]) => signedKeys.has(key)),
  ).toString();
  const { secret } = await auth.$context;
  if (!(await verifyOAuthQueryParams(signedQuery, secret))) {
    return new Response("This authorization request is invalid or expired.", {
      status: 400,
      headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  return demoResponse();
}

function tooManyRequests(retryAfterSeconds: number): Response {
  return Response.json(
    { error: "Tenant request limit reached. Please retry shortly." },
    {
      status: 429,
      headers: { "Retry-After": String(retryAfterSeconds), "Cache-Control": "no-store" },
    },
  );
}

export { TenantRateLimiter };

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && ["/demo", "/demo/callback", "/sign-in", "/sign-up"].includes(url.pathname)) {
      return demoResponse();
    }
    if (request.method === "GET" && url.pathname === "/demo-client.js") {
      return new Response(demoClientSource, {
        headers: {
          "Content-Type": "text/javascript; charset=utf-8",
          "Cache-Control": "public, max-age=300",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    const auth = createAuth(env);
    if (request.method === "POST" && url.pathname === "/demo/seed") {
      try {
        const session = await auth.api.getSession({ headers: request.headers });
        if (!session) {
          return Response.json({ error: "Sign in before seeding demo data." }, { status: 401 });
        }
        const identity = await resolveTenant(env.AUTH_DB, session.user.id);
        if (!identity) {
          return Response.json({ error: "No active company membership was found." }, { status: 403 });
        }
        const seeded = await seedDemoData(env.DATABASE_URL, identity.organizationId);
        return Response.json(seeded, { headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        logFailure("demo_data_seed_failed", error);
        return Response.json(
          { error: "Demo data could not be prepared. Please try again." },
          { status: 503, headers: { "Cache-Control": "no-store" } },
        );
      }
    }
    if (request.method === "GET" && url.pathname === "/consent") {
      try {
        return await consentResponse(request, auth);
      } catch (error) {
        logFailure("oauth_consent_page_failed", error);
        return new Response("Could not open the authorization request. Please restart it from your MCP client.", {
          status: 400,
          headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" },
        });
      }
    }
    if (url.pathname !== "/mcp") return auth.handler(request);

    const protectedHandler = requireMcpAuth(
      auth,
      async (authenticatedRequest, claims) => {
        if (typeof claims.sub !== "string") {
          return Response.json({ error: "The access token has no user identity." }, { status: 403 });
        }

        try {
          const identity = await resolveTenant(env.AUTH_DB, claims.sub);
          if (!identity) {
            return Response.json({ error: "No active company membership was found." }, { status: 403 });
          }

          const rate = await rateLimitForTenant(env, identity);
          if (!rate.allowed) return tooManyRequests(rate.retryAfterSeconds);

          // Each authenticated request gets a new server closed over its verified tenant.
          const mcpHandler = createMcpHandler(
            () => createServer(env, identity),
            {
              route: "/mcp",
              legacy: "reject",
              responseMode: "json",
              onerror: (error) => logFailure("mcp_protocol_error", error),
            },
          );
          return mcpHandler(authenticatedRequest, env, ctx);
        } catch (error) {
          logFailure("authenticated_mcp_request_failed", error);
          return Response.json(
            { error: "The request could not be completed. Please try again." },
            { status: 503, headers: { "Cache-Control": "no-store" } },
          );
        }
      },
      { resource: env.BETTER_AUTH_URL + "/mcp" },
    );

    try {
      return await protectedHandler(request);
    } catch (error) {
      logFailure("mcp_authentication_failed", error);
      return Response.json(
        { error: "Authentication could not be completed. Please retry." },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }
  },
} satisfies ExportedHandler<Env>;
