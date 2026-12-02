# Step 06 Submission Notes

## What I Built

I deployed the Stockroom sales MCP server as its own Cloudflare Worker. It uses Better Auth with D1 and reads company-scoped sales data from Neon.

## D1 Setup

- Database: `learn-mcp-step-06-auth`
- Binding: `AUTH_DB`
- Database ID: `f6401f71-ea5c-490e-ad78-cc8c286a839d`
- Migrations directory: `migrations`
- Auth migrations: applied successfully to the remote D1 database.

## Neon Setup

- Branch: `step-06`, created from the production branch.
- Cloudflare secret: `DATABASE_URL` is set to the step-06 branch connection string only.
- The main branch connection string was not used for the Worker secret.
- Applied the sales migration to this branch and seeded the demo organization with 5 customers, 8 products, and 10 orders.
- Root cause of empty sales lists: the seed used `org_test_sales_demo`, while Better Auth resolves the logged-in user's company to a different organization ID in D1.
- Updated `org_id` on the seeded customers, products, orders, and order items to the logged-in user's company ID in the step-06 Neon branch. The foreign-key constraints were restored in the same transaction; D1 and the production Neon branch were not changed.

## Deployment

- Worker: [learn-mcp-step-06](https://learn-mcp-step-06.step-01-hello-world.workers.dev)
- MCP Endpoint: https://learn-mcp-step-06.step-01-hello-world.workers.dev/mcp

## Verification

- The Worker root path (`/`) returns HTTP 404, as expected because no root page is defined.
- The MCP endpoint (`/mcp`) responds with `missing authorization header` when called without a token, confirming that the MCP server is running and protected.
- A temporary database probe through the deployed Worker returned `{"connected":true}`.
- I removed the temporary `__db_probe` route and redeployed the clean Worker.
- After the Neon fix, the deployed `get_schema` tool returned columns from `customers`, `products`, `orders`, and `order_items`.
- A temporary `__schema_probe` route exercised the actual `get_schema` implementation and was removed before the final clean redeploy.
- Verified `list_orders` returns 10 orders using the authenticated company's organization ID.

## What I Learned

I learned how to give each step its own D1 database and Neon branch, configure production bindings and secrets, and verify a protected MCP endpoint and its database connection without exposing credentials.
