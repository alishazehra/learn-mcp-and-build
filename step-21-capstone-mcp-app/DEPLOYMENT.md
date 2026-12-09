# Deploying Step 21

This page is the operator's view of the server: what runs where, how production, staging and local development stay apart, and how to release and roll back. The step README has the build prompts; this page is what you keep beside the release checklist.

## Environments

Production is the top-level Wrangler config (`learn-mcp-step-21`). Staging is `env.staging` (`learn-mcp-step-21-staging`). Development is `env.development`, a local-only environment started by `npm run dev` that uses the staging Neon branch and databases, never production.

| | Production | Staging | Development |
| --- | --- | --- | --- |
| Worker | `learn-mcp-step-21` | `learn-mcp-step-21-staging` | local `wrangler dev` |
| `/mcp` URL | `https://<your-domain-or-subdomain>/mcp` | not deployed (code-only) | `http://localhost:8787/mcp` |
| `BETTER_AUTH_URL` | production URL | staging URL | `http://localhost:8787` |
| D1 auth database | `learn-mcp-step-21-auth` | `learn-mcp-step-21-staging-auth` | local D1 state |
| Database connection | `DATABASE_URL` Worker secret (Neon connector role) | its own `DATABASE_URL` secret | ignored `.dev.vars` |
| Neon database | the Step 21 Neon database (`neondb`) | the staging Neon database | the staging Neon database |
| Queue + DLQ | `learn-mcp-step-21-events`, `…-dlq` | `learn-mcp-step-21-staging-events`, `…-dlq` | `learn-mcp-step-21-development-events`, `…-dlq` |
| Workflow | `learn-mcp-step-21-sales-reports` | `learn-mcp-step-21-staging-sales-reports` | `learn-mcp-step-21-development-sales-reports` |
| Cron | none (Free plan limit, see below) | `* * * * *` (config only) | none |
| Secrets | own values | not set (code-only) | ignored `.dev.vars` |

**Staging is a separate Worker with its own secrets.** The production Worker is fully wired. The staging Worker stays in `wrangler.jsonc` for parity and deploys with its own `DATABASE_URL`, `BETTER_AUTH_SECRET` and `REQUEST_STATE_HMAC_SECRET`; it never shares production's database or secrets.

**The production cron trigger is disabled.** The Workers Free plan allows 5 cron triggers per account and earlier steps use all of them, so Step 21's production config has no `triggers.crons`. The outbox still publishes on request paths after a write; only the every-minute scheduled sweep, which retries events left pending, is disabled. Do not remove an earlier step's cron to make room, and do not add this cron back without freeing a slot or upgrading the plan.

Step 21 connects directly to its Neon database with the `DATABASE_URL` Worker secret instead of Hyperdrive, so there is no shared database binding and no Hyperdrive config to create or reuse. The D1 tenant registry still resolves the tenant, and row-level security enforces isolation inside every transaction. Step 21 owns its D1 database, Queue pair and KV namespace.

Local development uses the staging branch and its data; it has no database of its own. `.dev.vars` holds the staging owner and connector URLs, while production owner URLs exist only in the protected CI production job or a separate privileged environment. The scripts stop if a URL points at the wrong host or database, or if the production and staging connector URLs share a password.

## What you create by hand

1. **Neon branches and databases.** No new branch is needed: Step 21 reuses Step 19's `step-19` (production) and `step-19-staging` branches and their databases. The Step 21 billing migrations are additive only (no drops), so Step 19 keeps working. Record the branch endpoints as `STEP_21_PROD_NEON_HOST` and `STEP_21_STAGING_NEON_HOST`.
2. **Apply the Neon migrations.** In a privileged environment that holds both owner URL sets, apply every database with `npm run db:neon:migrate:all -- --env all`. On this machine only the staging owner URLs exist, so apply staging with `npm run db:neon:migrate:all -- --env staging`; production migrations run from the protected CI production job. Migration `0001` creates `learn_mcp_connector` with `LOGIN` but no password, so it cannot sign in until you set one. On each branch, as `neondb_owner`, run `ALTER ROLE learn_mcp_connector WITH PASSWORD '<per-branch-password>';` with a different password per branch, then record the connector URLs. Production owner URLs are never stored on this machine.
3. **Seed staging and verify embeddings.** Run `npm run db:seed:sales -- --env staging` and `npm run embed -- --env staging` on this machine. Run the same commands with `--env production` only from the privileged environment. Loyalty to the environment is enforced by `scripts/neon-targets.mjs`: a URL that points at another host or database, or that reuses the other environment's connector password, stops the script.
4. **Two D1 databases.** `wrangler d1 create learn-mcp-step-21-auth` and `wrangler d1 create learn-mcp-step-21-staging-auth`. Save both IDs.
5. **The database URL.** Build `DATABASE_URL` from the Neon connector role and the branch endpoint. It is a Worker secret, never a `wrangler.jsonc` var; owner credentials are never stored in it.
6. **Add the resource IDs** to `wrangler.jsonc`: the D1 database IDs and the Queue names. `tests/step-isolation.test.mjs` fails on any missing or malformed ID, on reuse from an earlier step, and on any production/staging reuse.
7. **Apply the D1 migrations** with `npm run db:migrate:staging` and `npm run db:migrate:production`.
8. **Set Worker secrets per environment.** Run `wrangler secret put BETTER_AUTH_SECRET`, `wrangler secret put REQUEST_STATE_HMAC_SECRET` and `wrangler secret put DATABASE_URL` for production, and the same three with different values for staging.
9. **Create the GitHub Environment `production`** with required reviewers, and add the repository secrets listed below. Put the three production Neon secrets in that Environment, not in the repository scope. The `staging` Environment is created on first use; add the staging eval secrets there if you want them scoped to it.
10. **Confirm the CI chain.** `.github/workflows/step-21-ci.yml` is named `Step 21 CI`, which is the name `.github/workflows/step-21-deploy.yml` waits for. The deploy workflow has no staging job, because staging is code-only in Step 21. After a green CI run on `main` it goes straight to the production job, which waits for the `production` Environment's required reviewers; approve it there, or start the run by hand with **Run workflow**. Its eval job checks staging only when a staging MCP URL and token exist and otherwise records a skip, so it never blocks the release.
11. **Connect the clients** to production once. A new URL changes the token audience, so old tokens are rejected. Staging, when it becomes deployable, needs its own connection.

## GitHub secrets

| Secret | Used by |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Both deploys and both D1 migration steps |
| `CLOUDFLARE_ACCOUNT_ID` | Both deploys and both D1 migration steps |
| `STAGING_MCP_URL` | `evals:check` and `evals` |
| `STAGING_MCP_TOKEN` | `evals:check` and `evals` |
| `ANTHROPIC_API_KEY` | `evals` only; optional, and scoped to the eval workspace |
| `STEP_21_PROD_NEON_HOST` | Production Neon migration step; `production` Environment only |
| `STEP_21_PRODUCTION_SHARED_OWNER_URL` | Production Neon migration step; `production` Environment only |
| `STEP_21_PRODUCTION_TENANT_OWNER_URL` | Production Neon migration step; `production` Environment only |

The staging token is a dedicated OAuth access token, not a personal admin key. It expires, so rotate it on a schedule you write down. When it is absent, the eval step records a skip and the manual cross-client pass is the gate.

The three production Neon secrets are scoped to the `production` GitHub Environment, so only the approved production job can read them. They are never added to `.dev.vars` on a laptop. After approval, that job applies the production Neon migrations, then the D1 migrations, then deploys the Worker.

## Commands

```bash
npm run dev                 # local Worker against the staging databases
npm test                    # Node tests from Step 18
npm run test:workers        # Workers-runtime tests
npm run typecheck           # widgets, wrangler types, tsc
npm run check:architecture  # bash scripts/check-architecture.sh
npm run deploy:production   # build widgets and deploy production
npm run db:migrate:staging  # staging D1 migrations (staging stays code-only in Step 21)
npm run db:migrate:production
npm run db:neon:migrate:all -- --env staging  # staging Neon migrations on this machine
npm run db:neon:migrate:all -- --env all      # privileged environment/CI only
npm run evals:check         # tools and widgets exist on staging; no API credits
npm run evals               # automated eval; needs ANTHROPIC_API_KEY
```

On Windows, run the architecture check from Git Bash or WSL, or let CI run it on Ubuntu.

## Custom domain

If you have a Cloudflare-managed zone, add a custom domain to the production Worker and set `vars.BETTER_AUTH_URL` and the OAuth `resource` to it. Staging is code-only in Step 21, so only production gets a public hostname now. Without a zone, production uses `workers.dev`; change the placeholder `your-subdomain` values to your account's subdomain.

Changing the URL changes the resource audience. Clients reconnect after the change, and any token minted for the old URL stops working. That is the expected behaviour, not a bug.

## Rollback

Wrangler keeps deployed versions. To undo a release:

```bash
wrangler rollback --name learn-mcp-step-21
```

Preview the command with `--dry-run` first if you are unsure. A rollback changes the Worker version only; database migrations are forward-only, so a release that needs a migration should keep the old code compatible with the new schema for one release. Record the version you roll back to in `NOTES.md`.
