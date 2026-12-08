# Step 20 architecture boundaries

The server is one Cloudflare Worker. These are the boundaries every change must stay inside. `scripts/check-architecture.sh` enforces the ones a text search can see.

## Modules

- `src/index.ts` - the Worker entry point and MCP composition: tools, widget resources, auth routing, queue and scheduled handlers.
- `src/tenant.ts`, `src/tenant-router.ts`, `src/tenant-storage.ts` - resolve the company once per request and build tenant-scoped names and keys.
- `src/db/` - the only code that touches Postgres, through the tenant transaction helper. `src/db/periods.ts` is the only code that turns a period selector into UTC boundaries, and `src/db/sales-overview.ts` holds the KPI aggregates.
- `src/auth.ts` - Better Auth setup and the company-selection flow.
- `src/widgets/` - React MCP Apps widgets and their resources.
- `src/security.ts` - the tool-to-scope and role matrix.

## Rules

1. Only `src/db/index.ts` imports a database driver (`pg`, `@neondatabase/serverless`), runs `set_config`, or opens and closes a transaction.
2. Tools, resources and widgets never import the database driver, and widgets never import `../db`.
3. Durable Object names are built only by the tenant helpers: `idFromName` appears only in `src/user-state.ts` (around `userStateName(...)`) and `src/company-usage.ts` (around `companyUsageName(...)`).
4. Company-prefixed storage keys are built only by the tenant helpers in `src/tenant.ts` and `src/user-state-core.ts`.
5. No tool input schema accepts a company or user override: `src/tenant-inputs.ts` has no `orgId`, `org_id`, `userId` or `user_id` (except `switchCompany`'s `org_id_or_name`).
6. One tool result renders one widget through `src/widgets/frame.tsx`. There is no combined dashboard renderer, and the model's widget choice is advisory: the sales-dashboard skill orders the widgets.
7. The model never computes dates. Tools accept the period enum or one `YYYY-MM` month, and only `src/db/periods.ts` turns them into inclusive UTC boundaries.

Changing a rule and the code it governs is two changes, never one.

## Environments

The Worker runs in three Wrangler environments. Production is the top-level config; `env.staging` and `env.development` repeat every binding, because Wrangler bindings and vars do not inherit.

1. Production and staging reuse Step 19's Neon branches (`step-19` and `step-19-staging`) with their existing endpoint hosts and `learn_mcp_connector` passwords, because the Neon project is at its branch limit. The Step 20 billing migrations are additive only, so Step 19 keeps working on the same branch.
2. Production and staging never share a D1 database, Queue, Workflow, Durable Object namespace or `BETTER_AUTH_URL`. Hyperdrive is the one documented exception: Step 20 reuses Step 19's production Hyperdrive configs because the Cloudflare account is at its 10-config limit. `tests/step-isolation.test.mjs` compares the two configs and fails on any other shared resource.
3. Local development (`env.development`) points only at the staging branch and its data through `.dev.vars`, never at production. `NOTES.md` records which Neon databases each environment uses.
4. Neon scripts take `--env production`, `--env staging` or `--env all` and resolve connection strings from the environment or ignored `.dev.vars`; no script guesses an environment. `scripts/neon-targets.mjs` is the only module that maps an environment to its databases, hosts and connector passwords. Production owner URLs exist only in the protected CI production job or a privileged environment.
5. Secrets are set per environment with `wrangler secret put` and are never written to `wrangler.jsonc` or committed. Staging and production hold different `BETTER_AUTH_SECRET` and `REQUEST_STATE_HMAC_SECRET` values.
6. A deploy changes one environment. There is no shared queue between environments, because a Queue has one consumer.

