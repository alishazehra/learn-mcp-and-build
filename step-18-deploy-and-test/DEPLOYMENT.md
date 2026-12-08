# Deploying Step 18

This page is the operator's view of the server: what runs where, how production, staging and local development stay apart, and how to release and roll back. The step README has the build prompts; this page is what you keep beside the release checklist.

## Environments

Production is the top-level Wrangler config (`learn-mcp-step-18`). Staging is `env.staging` (`learn-mcp-step-18-staging`). Development is `env.development`, a local-only environment started by `npm run dev` that uses the staging Neon branch and databases, never production.

| | Production | Staging | Development |
| --- | --- | --- | --- |
| Worker | `learn-mcp-step-18` | `learn-mcp-step-18-staging` | local `wrangler dev` |
| `/mcp` URL | `https://<your-domain-or-subdomain>/mcp` | `https://learn-mcp-step-18-staging.<subdomain>.workers.dev/mcp` | `http://localhost:8787/mcp` |
| `BETTER_AUTH_URL` | production URL | staging URL | `http://localhost:8787` |
| D1 auth database | `learn-mcp-step-18-auth` | `learn-mcp-step-18-staging-auth` | local D1 state |
| Hyperdrive configs | `learn-mcp-step-18-shared`, `learn-mcp-step-18-tenant-1` | `learn-mcp-step-18-staging-shared`, `learn-mcp-step-18-staging-tenant-1` | staging configs, local connection strings |
| Neon branch | `step-18` | `step-18-staging` | `step-18-staging` |
| Neon databases | `step18_shared`, `step18_tenant_1` | `step18_staging_shared`, `step18_staging_tenant_1` | staging databases |
| Queue + DLQ | `learn-mcp-step-18-events`, `…-dlq` | `learn-mcp-step-18-staging-events`, `…-dlq` | `learn-mcp-step-18-development-events`, `…-dlq` |
| Workflow | `learn-mcp-step-18-sales-reports` | `learn-mcp-step-18-staging-sales-reports` | `learn-mcp-step-18-development-sales-reports` |
| Cron | `* * * * *` | `* * * * *` | none |
| Secrets | own values | own values | ignored `.dev.vars` |

Production and staging are separate Neon branches (`step-18` and `step-18-staging`). Each branch has its own endpoint host and its own `stockroom_connector` password, so a production credential cannot open staging and a branch-level restore or reset affects only one environment. Each branch holds a shared-tier database and one enterprise (dedicated) tenant database.

Local development uses the staging branch and its data; it has no database of its own. `.dev.vars` holds the staging owner and connector URLs, while production owner URLs exist only in the protected CI production job or a separate privileged environment. The scripts stop if a URL points at the wrong host or database, or if the production and staging connector URLs share a password.

## What you create by hand

1. **Neon branches and databases.** Create the `step-18` branch for production and the `step-18-staging` branch for staging, both from the Step 17 branch. Do not create staging from production, so no production data is copied into it. Each branch inherits the Step 17 databases, so rename them to the names in the table above: connect to another database on the branch (such as `neondb`) and run `ALTER DATABASE step16_shared RENAME TO step18_shared;`, then the same for the tenant database (`step18_tenant_1`, or `step18_staging_shared` and `step18_staging_tenant_1` on staging). The Neon docs show the [SQL rename](https://neon.com/docs/manage/databases#rename-a-database-with-sql). Creating empty databases with those names works too, because the migrations build the schema. Record the two endpoint hosts as `STEP_18_PROD_NEON_HOST` and `STEP_18_STAGING_NEON_HOST`.
2. **Apply the Neon migrations.** In a privileged environment that holds both owner URL sets, apply every database with `npm run db:neon:migrate:all -- --env all`. On this machine only the staging owner URLs exist, so apply staging with `npm run db:neon:migrate:all -- --env staging`; production migrations run from the protected CI production job. Migration `0001` creates `stockroom_connector` with `LOGIN` but no password, so it cannot sign in until you set one. On each branch, as `neondb_owner`, run `ALTER ROLE stockroom_connector WITH PASSWORD '<per-branch-password>';` with a different password per branch, then record the connector URLs. Production owner URLs are never stored on this machine.
3. **Seed staging and verify embeddings.** Run `npm run db:seed:sales -- --env staging` and `npm run embed -- --env staging` on this machine. Run the same commands with `--env production` only from the privileged environment. Loyalty to the environment is enforced by `scripts/neon-targets.mjs`: a URL that points at another host or database, or that reuses the other environment's connector password, stops the script.
4. **Two D1 databases.** `wrangler d1 create learn-mcp-step-18-auth` and `wrangler d1 create learn-mcp-step-18-staging-auth`. Save both IDs.
5. **Four Hyperdrive configs**, caching disabled, each pointing at its own branch database and connector role. Save all four IDs. Create the production configs from the privileged environment if you do not want a production connector URL on this machine.
6. **Replace the placeholder IDs** in `wrangler.jsonc`. The values start with `00000018-…` or `0000001800…`; the isolation test fails until they are real.
7. **Apply the D1 migrations** with `npm run db:migrate:staging` and `npm run db:migrate:production`.
8. **Set Worker secrets per environment.** Run `wrangler secret put BETTER_AUTH_SECRET` and `wrangler secret put REQUEST_STATE_HMAC_SECRET` twice: once for production and once with `--env staging`. Use different values in each environment.
9. **Create the GitHub Environment `production`** with required reviewers, and add the repository secrets listed below. Put the three production Neon secrets in that Environment, not in the repository scope. The `staging` Environment is created on first use; add the staging eval secrets there if you want them scoped to it.
10. **Confirm the CI chain.** `.github/workflows/step-18-ci.yml` is named `Step 18 CI`, which is the name `.github/workflows/deploy.yml` waits for. Both must be on `main` before the automatic staging deploy works; until then, run the deploy with **Run workflow**.
11. **Connect the clients** to each environment once. A new URL changes the token audience, so old tokens are rejected.

## GitHub secrets

| Secret | Used by |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Both deploys and both D1 migration steps |
| `CLOUDFLARE_ACCOUNT_ID` | Both deploys and both D1 migration steps |
| `STAGING_MCP_URL` | `evals:check` and `evals` |
| `STAGING_MCP_TOKEN` | `evals:check` and `evals` |
| `ANTHROPIC_API_KEY` | `evals` only; optional, and scoped to the eval workspace |
| `STEP_18_PROD_NEON_HOST` | Production Neon migration step; `production` Environment only |
| `STEP_18_PRODUCTION_SHARED_OWNER_URL` | Production Neon migration step; `production` Environment only |
| `STEP_18_PRODUCTION_TENANT_OWNER_URL` | Production Neon migration step; `production` Environment only |

The staging token is a dedicated OAuth access token, not a personal admin key. It expires, so rotate it on a schedule you write down. When it is absent, the eval step records a skip and the manual cross-client pass is the gate.

The three production Neon secrets are scoped to the `production` GitHub Environment, so only the approved production job can read them. They are never added to `.dev.vars` on a laptop. After approval, that job applies the production Neon migrations, then the D1 migrations, then deploys the Worker.

## Commands

```bash
npm run dev                 # local Worker against the staging databases
npm test                    # Node tests from Step 17
npm run test:workers        # Workers-runtime tests
npm run typecheck           # widgets, wrangler types, tsc
npm run check:architecture  # bash scripts/check-architecture.sh
npm run deploy:staging      # build widgets and deploy env.staging
npm run deploy:production   # build widgets and deploy production
npm run db:migrate:staging
npm run db:migrate:production
npm run db:neon:migrate:all -- --env staging  # staging Neon migrations on this machine
npm run db:neon:migrate:all -- --env all      # privileged environment/CI only
npm run evals:check         # tools and widgets exist on staging; no API credits
npm run evals               # automated eval; needs ANTHROPIC_API_KEY
```

On Windows, run the architecture check from Git Bash or WSL, or let CI run it on Ubuntu.

## Custom domain

If you have a Cloudflare-managed zone, add a custom domain to the production Worker and set `vars.BETTER_AUTH_URL` and the OAuth `resource` to it. Staging keeps its `workers.dev` hostname. Without a zone, both environments use `workers.dev`; change the placeholder `your-subdomain` values to your account's subdomain.

Changing the URL changes the resource audience. Clients reconnect after the change, and any token minted for the old URL stops working. That is the expected behaviour, not a bug.

## Rollback

Wrangler keeps deployed versions. To undo a release:

```bash
wrangler rollback --name learn-mcp-step-18
```

Preview the command with `--dry-run` first if you are unsure. A rollback changes the Worker version only; database migrations are forward-only, so a release that needs a migration should keep the old code compatible with the new schema for one release. Record the version you roll back to in `NOTES.md`.
