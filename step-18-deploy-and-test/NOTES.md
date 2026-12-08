Production URL= https://learn-mcp-step-18.alishazehra645.workers.dev/mcp

## Environments

- **Production:** https://learn-mcp-step-18.alishazehra645.workers.dev/mcp
- **Staging:** https://learn-mcp-step-18-staging.alishazehra645.workers.dev/mcp

## Architecture

- **Runtime:** Cloudflare Workers, deployed with Wrangler environments: `development` (local), `staging` and `production`.
- **Bindings:** D1 for auth, two Hyperdrive configs for Neon (shared and tenant-1), Queues with a dead-letter queue, a Durable Object for per-user state, and a Workflow for sales reports.
- **Neon branches:** `step-18` is production and `step-18-staging` is staging.
- **Databases per environment:** `step18_shared` and `step18_tenant_1`, separate per environment, with no data shared between them.
- **Secrets:** set per environment with Wrangler secrets, never committed; `.dev.vars.example` is the only committed template.
- **CI/CD:** GitHub Actions runs the tests, deploys to staging, and requires a manual approval before production.
- **Rollback:** Wrangler versions / `wrangler rollback`.

## What was done

- **Staging:** deployed and tested in Claude.ai - 5 customers, 10 orders, 10% discount PASS.
- **Production deploy:** D1 `learn-mcp-step-18-auth`, Hyperdrive shared and tenant-1 with caching OFF, Queues events and DLQ, fresh secrets, production `BETTER_AUTH_URL`.
- **Production Neon migrations:** 11 tables in both `step18_shared` and `step18_tenant_1`, 14 migrations.
- **Connector role hardened:** `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS` - tenant isolation safe.
- **Practice rollback:** deployed a second version, rolled back to `0b09a547`, verified 200/401, redeployed the latest `af094c83`.
- **Production test PASS in Claude.ai:** created Test Customer `test@example.com` Karachi (ID `cc79f966-e322-45d7-a0f2-4ccbbe5ba5da`); List Customers shows 1 customer.
- **Gates:** `npm test` 99 passed, `test:workers` 54 passed, `typecheck` exit 0, `check:architecture` PASSED.

Practice: 1 C, 2 A, 3 B, 4 C, 5 B, 6 A, 7 D, 8 C, 9 D, 10 A

## Reflection

**What I learned:** how a production MCP server is assembled and kept apart from staging, from bindings and secrets to database migrations and rollback.

**What was hard and how I got past it:** the Neon connector role had `BYPASSRLS` and other unsafe attributes, so the migrations refused to run; I deleted and recreated the role via SQL with safe attributes, updated both Hyperdrive configs, and reran the migrations.

**What I will learn next on my own:** how to read Workers traces and set up automated alerts, so a production regression is caught before a client reports it.
