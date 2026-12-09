# Security

Stockroom Inventory is a multi-tenant remote MCP server: one Worker serves many companies, and a
company is chosen when the user connects. This document states the trust boundaries, the ranked
threat model with the executable proof for each risk, and the limits that remain.

## Trust boundaries

| Boundary | What crosses it | Control |
| --- | --- | --- |
| Client → Worker | OAuth access token, tool calls | Better Auth bearer verification: signature, issuer, audience, expiry, `mcp` scope, then one sales scope per tool |
| Worker → D1 | User, company, role, tier | Membership and role are read from D1 on every request; the company comes from the verified token, never from tool input |
| Worker → Neon | Business SQL | One `DATABASE_URL` secret (connector role, `NOBYPASSRLS`); every query runs in a transaction that first sets `app.tenant_id` to the verified company |
| Worker → KV | Supplier pages, settings, import jobs | Keys are built with `companyScopedKey`: `org:<orgId>:...` |
| Worker → Queues | CSV import jobs | The message carries `orgId`, `userId`, `jobId`, `csv`; the consumer re-resolves the tenant and re-checks the manager role |
| Worker → Durable Objects | Usage counters, per-user state | Object names come from tenant helpers (`org:<orgId>:user:<userId>`) |

## Threat model and ranked risks

| Risk | Control | Executable proof |
| --- | --- | --- |
| Cross-tenant authorization/data leak | Every business table carries `org_id` and has forced row-level security with `USING` and `WITH CHECK` on `app.tenant_id`; the tenant is set per transaction from the D1-verified company; tools never accept a company or user override | `tests/inventory-isolation.test.mjs` (forced-RLS model hides tenant B customer, product, and order rows from tenant A), `tests/tenant.test.mjs`, `tests/cache.test.mjs`, `tests/import-queue.test.mjs` |
| Wrong-resource, expired, or forged bearer | Signature, issuer, audience (`<origin>/mcp`), expiry and required scopes are verified before any tool runs; protected-resource metadata is the only public hint | `tests/oauth-scope.test.mjs` (a token for another audience is rejected), `tests/oauth-flow.test.mjs` |
| Stale authority in delayed work | Queue and background paths re-resolve membership and manager role in D1 immediately before writing, and refuse when it changed | `tests/import-queue.test.mjs` ("a user demoted after queueing is refused and nothing is imported") |
| State-handle hijacking / cross-user task or draft access | Confirmation state is HMAC-sealed and bound to company, user, request method, tool, arguments digest and phrase; import jobs are keyed per company | `tests/destructive-confirmation.test.mjs` ("sealed confirmation state rejects replay from another company or user"), `tests/import-jobs.test.mjs` |
| Prompt injection in untrusted sales text | Every tool result is marked with the untrusted-business-data notice; supplier, product and order notes are returned as data, never executed; inputs are Zod-validated | `tests/workers/unit/confirmation-and-boundaries.vitest.ts` ("untrusted business data"), `tests/security-secrets.test.mjs` |
| Confirmation substitution/replay | Approve/reject and stock adjustments require a sealed two-round-trip state whose payload carries the canonical argument digest; a retry with the verified state confirms exactly once, a decline cancels, and the server never asks a second time | `tests/destructive-confirmation.test.mjs` |
| Scope escalation (`sales:admin`) | Each tool maps to a scope and a role; admin tools require both `sales:admin` in the token and the current manager role from D1. Authorize requests request all three sales scopes, but a staff token with `sales:admin` still fails the role check | `tests/workers/unit/tool-permissions.vitest.ts`, `tests/oauth-path.test.mjs`, `tests/billing-gate.test.mjs` |
| OAuth metadata SSRF or redirect abuse | Client metadata fetches allow only the Claude and ChatGPT hosts over HTTPS and never follow redirects | `tests/cimd-security.test.mjs`, `tests/mcp-http.test.mjs` |
| Malformed or oversized tool input / resource exhaustion | `.strict()` Zod schemas with enums, UUIDs, length caps and pagination limits (CSV capped at 100 KB); per-user read/write limits in a Durable Object | `tests/tenant.test.mjs` (every schema rejects `org_id`/`user_id`), `tests/workers/unit/company-usage.vitest.ts` |
| Secret or private data leakage through logs, errors, tool output, or widgets | Secrets live in Worker secrets and the ignored `.dev.vars`; tool errors are short and generic; audit events hash company and user IDs; widgets receive only the tool payload | `tests/security-secrets.test.mjs`, `tests/tool-audit.test.mjs` |
| Duplicate or lost asynchronous work | Queue delivery is at least once, the product upsert is idempotent on `(org_id, sku)`, a failing row is collected instead of aborting, retries back off, and a dead-letter consumer records the final failure in the job status | `tests/import-queue.test.mjs` (retry, DLQ), `tests/import.test.mjs` (a row failure does not stop the rest) |

## Token, audience and scope checks

- The MCP endpoint requires a bearer token whose audience is `<BETTER_AUTH_URL>/mcp` and issuer is
  `<BETTER_AUTH_URL>`; a token minted for another service is rejected.
- The token must carry the `mcp` scope, plus the scope of the tool being called
  (`sales:read`, `sales:write` or `sales:admin`). Scope matching is exact, so `sales:readonly` does
  not satisfy `sales:read`.
- The role is never taken from the token. It is re-read from D1 on every request, so a removal or
  demotion applies to the very next call.

## Least privilege

| Role | Bootcamp role | Can do |
| --- | --- | --- |
| Staff | `member` | Read tools and write tools (stock adjustments, creating purchase orders of $500 or less) |
| Manager | `admin` | Everything staff can do, plus approving/rejecting purchase orders, updating suppliers, starting CSV imports, and changing the plan |

- A purchase order above $500 created by staff is stored as `pending_approval`; a manager can
  approve or reject any pending order.
- The Neon connector role is `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOINHERIT`,
  `NOREPLICATION`, `NOBYPASSRLS`; it has no TRUNCATE and cannot run schema migrations.

## Confirmations

`approve_purchase_order`, `update_stock` (and any other destructive action) use the stateless
`input_required` pattern:

- The first call returns an elicitation form (or a sealed `requestState` for clients without form
  elicitation) and makes no change.
- The state is signed with `REQUEST_STATE_HMAC_SECRET`, expires after 5 minutes, and is bound to the
  company, user, request method, tool name, canonical argument digest and confirmation phrase.
- A retry carrying the verified state is the user's confirmation and completes the action; a form
  decline/cancel returns "Action cancelled. No change was made." The server never issues a second
  prompt, so a client cannot be trapped in an elicitation loop.
- `update_supplier` and `start_csv_import` are manager-only but do not require a typed confirmation.

## Tenant scoping of KV, Queues and Durable Objects

- **KV**: supplier pages, company settings and import jobs use `org:<orgId>:...` keys. A cache miss
  or a KV outage falls back to Neon; a KV failure never fails a tool.
- **Queues**: every import message carries `orgId` and `userId`. The consumer resolves the tenant
  from D1 using those IDs, rejects a message that does not match the resolved tenant, re-checks the
  manager role, and runs the import inside that tenant's transaction. Job status is stored under the
  tenant's key, so another company's job ID reads as not found.
- **Durable Objects**: usage and per-user state objects are named from the verified company and
  user IDs, never from tool input.

## Secrets

| Secret | Use |
| --- | --- |
| `DATABASE_URL` | The Neon connector connection string; a Worker secret |
| `BETTER_AUTH_SECRET` | Session/token signing and OAuth key encryption |
| `REQUEST_STATE_HMAC_SECRET` | Sealing confirmation state |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Billing only; not configured in this deployment |

Local values live in the git-ignored `.dev.vars`; `.dev.vars.example` carries placeholders only.

## Running the proofs

```bash
npm run typecheck
npm test
npm run test:workers
bash scripts/check-architecture.sh
```

## Known limits

- **No Hyperdrive.** The Worker connects directly to Neon with the `DATABASE_URL` secret (Neon
  serverless driver). There is no connection pooling layer in front of Neon.
- **No billing tables in the live database.** `plans`, `company_subscriptions`, `checkout_sessions`
  and `stripe_events` were never migrated into the current Neon database. The usage gate therefore
  fails open (a lookup failure never blocks a tool), usage limits are not enforced, and
  `get_my_plan` reports an error. Applying `db/migrations/0014_billing.sql` with the database owner
  restores them.
- **One database connection.** With a single `DATABASE_URL`, enterprise tenants cannot be routed to
  a dedicated database; forced RLS remains the isolation boundary, and the tier/binding check in the
  tenant router still fails closed on an inconsistent registry row.
- **Automated evals were not run.** No `ANTHROPIC_API_KEY` or staging MCP token is available in this
  environment; the cross-client pass in Claude.ai and ChatGPT is manual.
- **Schema changes need the owner.** The connector role cannot create tables, so migrations run
  with the Neon owner URL from a privileged environment.
