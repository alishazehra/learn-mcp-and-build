# Stockroom Sales MCP Server — Step 07

This folder contains a Step 06 based implementation of Stockroom's authenticated sales MCP server. It uses Better Auth with D1, Neon Postgres with Drizzle, per-request tenant resolution, the stateless MCP SDK v2 handler, and a tenant-keyed Durable Object rate limiter.

**Target MCP URL:** https://learn-mcp-step-07.step-01-hello-world.workers.dev/mcp  
**Browser demo:** https://learn-mcp-step-07.step-01-hello-world.workers.dev/demo

The Worker is deployed with its own Step 07 D1 database and Neon branch.

## Before first deploy

Step 07 uses resources separate from Step 06. Do not point DATABASE_URL at Step 06 or the production branch.

1. Create a Neon branch named step-07 from the Step 06 branch. Use its connection string for local development and the Worker secret.
2. Create the Step 07 sign-in database:

       npx wrangler d1 create learn-mcp-step-07-auth

   Put the returned database ID in the AUTH_DB entry in wrangler.jsonc, replacing the placeholder ID.
3. Copy .dev.vars.example to .dev.vars. Set a new random BETTER_AUTH_SECRET and the Step 07 branch connection string as DATABASE_URL.
4. Install dependencies and apply auth and sales migrations:

       npm install
       npm run db:migrate:remote
       npm run db:neon:migrate

5. Add the production secrets to this Worker:

       npx wrangler secret put BETTER_AUTH_SECRET
       npx wrangler secret put DATABASE_URL

   Enter the new secret and the Step 07 Neon branch connection string when prompted. Never use the production branch URL.
6. Deploy:

       npm run deploy

The TenantRateLimiter Durable Object namespace is created by the migration in wrangler.jsonc during deployment. The default limit is 120 authenticated MCP requests per tenant per minute; change RATE_LIMIT_PER_MINUTE in the Worker vars to tune it.

### Seed demo sales rows

The seed script requires the organization ID resolved for the signed-in test user. This avoids the Step 06 mismatch where demo rows belonged to a placeholder company.

1. Sign in once through the server's OAuth flow.
2. Resolve the user's personal organization ID from the Step 07 D1 database:

       SELECT member.organization_id
       FROM member
       JOIN organization ON organization.id = member.organization_id
       WHERE member.user_id = '<signed-in-user-id>';

3. Set TARGET_ORG_ID to that organization ID and run npm run db:seed:sales. Keep DATABASE_URL set to the Step 07 Neon branch.

## Connect a client

### Claude Desktop

Add the remote server as a custom connector in Claude Desktop. Open **Customize → Connectors → Add custom connector**, enter the MCP URL above, and complete the Better Auth sign-in. The connector uses Claude's remote MCP flow, so the Worker must be publicly reachable over HTTPS. See [Claude's remote connector instructions](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).

### MCP Inspector

Start the Inspector:

       npx @modelcontextprotocol/inspector

Choose **Streamable HTTP**, enter the MCP URL, connect, and complete the OAuth flow. Use the Inspector to list tools and call them with a signed-in test account. See the [MCP Inspector guide](https://modelcontextprotocol.io/docs/tools/inspector).

### Browser demo

Open /demo to create an account or sign in. The demo registers a public OAuth client, uses PKCE, resumes through the `/sign-in`, `/sign-up`, and signed `/consent` pages, exchanges the authorization code, and loads tools automatically. Its short-lived access token stays in the current tab's session storage. Run `npm run build:demo` after changing the browser client.

## Tools

| Tool | Description |
| --- | --- |
| list_customers | Paginated customers for the authenticated company |
| list_products | Paginated products and unit prices for the authenticated company |
| list_orders | Paginated orders for the authenticated company |
| get_order | One company-scoped order with line items and total |
| get_schema | Column and relationship metadata for the four fixed sales tables |
| list_company_members | Company members; admins only |

No tool accepts a user ID or company ID. The server verifies the OAuth token, resolves the user's current membership in D1 on every request, and uses that organization ID in every Neon data query. The rate limiter uses a Durable Object named from the verified organization ID.

## Errors and limits

Input schemas validate tool arguments. Known errors return short actionable messages; unexpected database or auth failures return generic responses. Internal logs record the error type and tool/event name without sending stack traces or database details to the client.

Authenticated MCP requests share one fixed-window limit per company. When a tenant reaches the limit, the server returns HTTP 429 with a Retry-After header. The Durable Object stores a single counter row per tenant and keeps that counter outside Worker memory.

## Tenant isolation check

       npm run test:tenant-isolation
       npm run typecheck

The Vitest test exercises the same tool-handler functions used by the MCP server with User A and User B fixtures. It checks all sales list tools and verifies User A cannot fetch User B's order by guessing its UUID.
