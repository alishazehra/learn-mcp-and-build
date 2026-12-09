## Live MCP URL

https://learn-mcp-step-20.alishazehra645.workers.dev/mcp

## 1. Project Overview

This is **Stockroom's sales connector**, a remote MCP server for a startup that sells AI-native back-office software to small distributors and retailers. Staff ask sales questions in plain language ("how did we do last month?") and the model picks the right tools and widget, with each company's data kept apart. Step 20 turns it into something sellable: plans, Stripe billing, usage limits, a plan-check design, and the materials for Claude's and ChatGPT's directories.

| | |
| --- | --- |
| **MCP URL** | https://learn-mcp-step-20.alishazehra645.workers.dev/mcp |
| **Worker name** | `learn-mcp-step-20` |
| **Server version** | `1.0.0` (`serverInfo` in `src/mcp-http.ts`) |
| **Last deployed Worker version** | `dfb6b4c4-342f-4cbd-b299-6b1a16eb109f` |
| **Stack** | TypeScript on Cloudflare Workers, Wrangler, D1, Neon Postgres through Hyperdrive, Durable Objects, Queues, Workflows, Stripe (test mode), React MCP Apps widgets |

## Plan Tests

| # | Test | Plan shown | Result |
| --- | --- | --- | --- |
| 1 | `get_my_plan` before purchase | Free | ✅ PASS |
| 2 | `upgrade_plan` + Stripe test payment (`4242…`) | Pro (active) | ✅ PASS |
| 3 | Cancel the subscription in Stripe | Free (canceled) | ✅ PASS |

## 2. Detailed Architecture

### Client layer

- **claude.ai / Claude Desktop** and **ChatGPT** both connect to the same remote MCP server over HTTPS. Each client discovers the server's OAuth metadata, runs the sign-in and consent flow, then sends MCP JSON-RPC requests to the `/mcp` endpoint with a Bearer token.
- The client is the *model host*: it decides which tools to show the model and which widgets it can render. MCP Apps widgets are rendered by the host from `ui://` resources the server returns.
- ChatGPT can connect as a custom MCP server (Plugins / developer mode). A public ChatGPT listing has stricter rules than Claude's directory (see the widget layer below).

### Transport

- **Streamable HTTP**, stateless, protocol revision **2026-07-28**, at `/mcp` (`POST` for JSON-RPC, `OPTIONS` for CORS preflight). There is no protocol session and no `initialize` handshake.
- Every request carries the reserved `_meta` envelope (`protocolVersion`, `clientCapabilities`, `clientInfo`) and the `Mcp-Method` / `Mcp-Name` routing headers, which `src/mcp-http.ts` and the SDK validate.
- Unauthenticated `/mcp` calls return **401** with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource", scope="mcp"`.
- `/stripe/webhook` is a separate plain HTTP route (see the billing layer).

### Auth layer

- **Better Auth** with its OAuth provider and MCP plugin (`src/auth.ts`), plus the organization plugin for companies, memberships and roles.
- Clients register by **CIMD** (client metadata URL, e.g. Claude's) or **dynamic client registration**. `oauthClient`, `oauthConsent` and the signing keys live in **D1**.
- Tokens are **ES256 JWTs** signed by a key in D1 and published at `/jwks`. The claims carry `sub`, `reference_id` (the company chosen at consent), `sid`, `scope` and `exp`.
- `requireMcpAuth` checks signature, issuer, **audience** (`${BETTER_AUTH_URL}/mcp`), expiry and the required `mcp` scope before any handler runs.
- **`BETTER_AUTH_URL`** is the public base URL (`https://learn-mcp-step-20.alishazehra645.workers.dev` in production, `http://localhost:8787` locally). **`BETTER_AUTH_SECRET`** is a Wrangler secret used for session/token signing and for encrypting stored key material.
- Consent flow: sign in at `/sign-in` → choose a company at `/select-company` → approve scopes at `/consent`. The server upgrades the authorize request with `sales:read` and `sales:write` (`withRequiredSalesScopes`) so a connector that asks only for `mcp` still gets the scopes the write tools need.
- The redirect/callback URI is the client's registered `redirect_uri`, validated against the client's metadata; the server's own base is `BETTER_AUTH_URL`.

### Worker layer

- One **Cloudflare Worker**, entry point `src/index.ts`, built and deployed with **Wrangler** (`wrangler.jsonc`).
- Wrangler environments: **production** (top-level config), **staging** (`env.staging`) and **development** (`env.development`, local `wrangler dev`).
- Routing in `fetch`:
  1. `/mcp` → CORS preflight, then the authenticated MCP handler.
  2. `/stripe/webhook` → the Stripe webhook (no user auth; the signature is the proof).
  3. `/sign-in`, `/consent`, `/select-company` → HTML pages.
  4. Everything else → Better Auth's OAuth handler.
- The Worker also exports a `queue()` consumer and a `scheduled()` outbox publisher. The production cron is disabled because the Free plan allows 5 cron triggers and earlier steps use them all.
- The MCP server is created per request by `createSalesMcpServer(tenant, env, ctx)`, so no state is kept in Worker memory.

### Tool layer

- Tools are registered in `registerSalesTools()` (`src/index.ts`) and `registerSalesReportTools()` (`src/sales-report-tools.ts`). `installToolAudit` wraps each registration to count the call for the per-user request limit and to log one JSON line per call.
- **38 tools** are registered:

  `add_policy_document, add_to_draft, approve_report, cancel_sales_report, clear_draft, confirm_sales_report_task, create_customer, create_order, create_product, find_products, generate_sales_report, getActiveCompany, get_company_playbook, get_my_plan, get_order, get_report_status, get_sales_overview, get_sales_summary, get_sales_threshold, get_schema, listCustomers, listOrders, listOrganizations, listProducts, list_company_members, list_customers, list_orders, list_products, list_recent_events, open_order_form, search_sales_policy, show_event_report, start_sales_report, submit_draft, switchCompany, update_company_playbook, upgrade_plan, view_draft`

- **`get_my_plan`** (read): shows the company's billing plan and its limits (calls, reports, users) on the KPI widget.
- **`upgrade_plan`** (admin): creates a Stripe Checkout Session for Pro or Team and returns it through URL-mode elicitation, with a plain-link fallback.
- Business tools include read tools (customers, products, orders, sales summary/overview, policies, events, schema, members), write tools (create customer/product/order, drafts, policy documents, playbook) and report/task tools.
- `src/security.ts` maps every tool to a scope (`sales:read`, `sales:write`, `sales:admin`) and a minimum role; an unmapped tool is denied by default.

### Database layer

- **D1** (`learn-mcp-step-20-auth`) holds Better Auth data: users, sessions, organizations, members, OAuth clients and consents, JWKS signing keys, the tenant registry and company playbooks.
- **Neon Postgres** holds business data. The Worker reaches it only through **Hyperdrive** (two configs: `HYPERDRIVE_SHARED` and `HYPERDRIVE_TENANT_1`), with query caching off.
- `TenantContext` is resolved once per request from the verified token plus current D1 membership. It carries `orgId`, `userId`, role, **tier** (`shared` or `dedicated`) and the database binding.
- **Shared vs enterprise:** shared-tier companies live in the shared database under row-level security; an enterprise company gets its own dedicated Neon database.
- **`org:<orgId>` isolation:** every business table carries `org_id`, RLS is forced with `USING` and `WITH CHECK` on `current_setting('app.tenant_id')`, and the tenant is set per transaction by `src/db/index.ts`. Durable Objects are named `org:<orgId>:user:<userId>`, so one company can never count against another.
- Billing tables (migration `0014_billing.sql`): `plans` (global catalog), `company_subscriptions` and `checkout_sessions` (tenant RLS), `stripe_events` (global idempotency). Two `SECURITY DEFINER` functions are the only way a webhook maps a Stripe ID to a company.

### Billing layer

- **Stripe in test mode.** `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` are Wrangler secrets, never committed.
- Price IDs live in the Neon `plans` table (not in code): **Free $0**, **Pro $19/month**, **Team $49/month**, created by `scripts/stripe-setup.mjs`.
- **Upgrade flow:** `upgrade_plan` creates a Checkout Session on the server for the signed-in company (admin only), records the session ID against that company in `checkout_sessions`, and returns the URL through URL-mode elicitation (or a plain link for clients without it). Card details never touch the chat or a widget.
- **Webhook flow (`POST /stripe/webhook`):**
  1. Verify the `Stripe-Signature` HMAC over the raw body with the webhook secret and a timestamp tolerance.
  2. Check the event ID in `stripe_events`; a repeat does nothing.
  3. Find the company only from the stored record - `billing_company_for_checkout_session` / `billing_company_for_subscription`, never from metadata or the client.
  4. Build the service tenant from D1, then `withTenantDatabase` sets `app.tenant_id` before the plan changes.
  5. Apply with a version guard (`WHERE company_subscriptions.version < EXCLUDED.version`), so an older event cannot undo a newer one.
- **`checkout.session.completed`** → Free to Pro (active). **`customer.subscription.deleted`** (cancel) → Pro/Team back to Free, status `canceled`.
- **Bug fixed:** the Worker pinned `stripe-version: 2026-02-25`, which Stripe rejects with `invalid_request_error` ("Invalid Stripe API version"). The header is removed and the error body is now logged.

### Frontend / widget layer

- Five MCP Apps widgets in `src/widgets/`: `kpiCard`, `dataTable`, `barChart`, `orderForm`, `salesReport`, sharing `contract.ts`, `frame.tsx` and `format.ts`. One tool result renders one widget; the skill orders them (KPI, chart, table, narrative).
- Widgets are React bundles inlined into `ui://` resources, themed with host CSS variables (`applyHostStyleVariables`), support light/dark, and render all database text through React text nodes (no raw HTML).
- Tool annotations set `title`, `readOnlyHint`, `destructiveHint` and `idempotentHint`; widget-only helper tools would set `_meta.ui.visibility: ["app"]`.
- **ChatGPT listing mode (`LISTING_CHANNEL=chatgpt`) is planned, not implemented.** OpenAI guideline 5.1 forbids a plugin from showing plans, promoting upgrades or linking to checkout, so that mode keeps limits and the "needs a higher plan" explanation but drops prices, the upgrade link and the `upgrade_plan` tool. Claude keeps the full mode.

### Logging

- **`wrangler tail`** streams the Worker's logs.
- Tool calls log one JSON line: `{event, tool, userId (pseudonymous hash), durationMs, result, errorType}` - no arguments, tokens or customer data.
- Stripe failures log `{event: "stripe_request_failed", path, status, type, code, param, message}` from the Stripe error body (no key or customer data), and `upgrade_plan` returns the type/code/param to the user.
- Workers observability is enabled in `wrangler.jsonc`, with platform invocation logs suppressed.

## 3. README Practice Answers

The Step 20 README has **ten practice questions** and no separate architecture-question section; its architecture ideas ("Why this technology", "Key concepts") are covered in Section 2 above. Each answer below is the README's key, checked against this repo.

**1. A paid plan allows 1,000 report runs a month. Where must the check happen?**
**D - on the server, on every call, against the company's usage count.** The Worker path checks permissions per call and the design puts plan/usage checks there too. Hiding a button, metered Stripe billing or a tool description cannot stop a direct call. **_Code status:_ Implemented - CompanyUsage Durable Object (org:<orgId>) counts every call on the server, before the tool handler runs.**

**2. A user asks to upgrade from inside Claude. How should payment happen?**
**B - a URL-mode elicitation opens Stripe Checkout outside the chat.** Implemented in `upgradeResponse` (`inputRequired.elicitUrl` when the client declares URL elicitation) with a plain-link fallback, and `createCheckoutSession` on the server. A card element in chat, an OAuth sign-in to Stripe, or charging a saved card after a form are all wrong.

**3. Stripe sends the same `checkout.session.completed` twice. What should the handler do?**
**A - verify the signature and record each event ID so repeats do nothing.** Implemented: `stripe_events` + `stripeEventExists` / `recordStripeEvent`, plus the version guard.

**4. Two calls arrive at once with one report run left. Where should usage be counted?**
**C - in a Durable Object named from the company ID alone.** That is the design (serialized atomic counting). **Code status: Implemented - org-level counter in CompanyUsage DO, tested with 20 concurrent calls in tests/workers/unit/company-usage.vitest.ts.**

**5. A costly action will start a paid job and the client supports elicitation. What happens first?**
**B - a form elicitation stating the cost, with a two-call fallback.Code status: Implemented - requireDestructiveConfirmation asks "This report will use X% of your monthly report limit" before generate_sales_report / start_sales_report run.**

**6. A personal `~/.claude/skills/` skill works locally but not in a cloud session. Why?**
**A - cloud sessions load skills enabled for the Claude account, not `~/.claude/skills/`.** This is about Claude Code, not this server; the repo's `.claude/skills/` travel with the fork.

**7. Stockroom wants its server in Claude's directory. What does a reviewer expect?**
**C - the checklist, privacy policy, terms, a test account and screenshots.** `DISTRIBUTION.md` holds the checklist and drafts; the public pages, test accounts and screenshots are still TODO.

**8. A client company wants a server only for its staff, with no public listing. What fits?**
**D - a custom connector added by URL, behind the company's sign-in.** This server already supports custom-connector connections with OAuth; a directory listing is optional.

**9. To test billing, a developer adds a Stripe MCP server to Claude Code. Which config fits?**
**D - a test-mode key at project scope, with every write set to ask.** This is a Claude Code setup choice, not code in this repo.

**10. A founder prices the Pro plan. Which input matters most for usage limits?**
**A - what each call costs to run, so limits keep usage within the price.** The plan design in the step notes starts from cost per call.

## 4. Verified Test Results

| Test | Result | Source |
| --- | --- | --- |
| `get_my_plan` | ✅ **Free** | Verified live against the production server |
| `upgrade_plan` for Pro | ✅ **Stripe Checkout URL returned** | Verified live after removing the invalid `stripe-version` header |
| Stripe test card `4242 4242 4242 4242` | ✅ **Pro, active** | Learner's test-mode purchase; the webhook applied it |
| Cancel in the Stripe Dashboard | ✅ **Free, status canceled** | Learner's test; `customer.subscription.deleted` webhook |
| ChatGPT `get_my_plan` | ✅ **Free: 100 calls, 5 reports, 1 user** | Learner's ChatGPT session (the Free plan's limits) |


The billing tests in the repo also pass: signatures, company-only lookup, duplicate/older events, and the no-metadata checkout request (`tests/stripe-billing.test.mjs`).

## Usage Gate Implemented

- `CompanyUsage` Durable Object, one per company, named from the verified company ID with `companyUsageName()` (`org:<orgId>`) and bound as `COMPANY_USAGE` in every Wrangler environment (migration `v2`).
- The gate runs in `src/index.ts` `fetch()` after the tool name is resolved and the permission check passes, before any tool handler: it reads the company's plan from Neon, checks seats in D1, counts the call in the company object, and checks the report limit for report tools.
- Over-limit calls get an `isError: true` tool result (not a JSON-RPC transport error) with the real request ID, a recoverable message and the `https://learn-mcp-step-20.alishazehra645.workers.dev/plans` upgrade link. `get_my_plan` and `upgrade_plan` stay available so a limited company can still see its plan and pay.
- Usage is stored per month in the company object, isolated by company: one company's calls never count against another's.
- `get_my_plan` now shows calls and reports used against the limits.

## Cost Confirmation Implemented

- Before `generate_sales_report` and `start_sales_report` run, the server computes how much of the monthly report limit the action will use and asks through `requireDestructiveConfirmation` (the Step 16 sealed `requestState` helper): "This report will use X% of your monthly report limit (N of M)."
- Form-capable clients get form-mode elicitation; clients without elicitation get the sealed `requestState` fallback and retry with `confirmation_token` and `confirmation: CONFIRM`.
- After confirmation, the report slot is reserved atomically in the company Durable Object, so concurrent reports cannot pass the limit.
- `upgrade_plan` still uses URL-mode elicitation to Stripe Checkout; it was not changed to a card form.

## Billing Test Results

| # | Required test | Where | Result |
| --- | --- | --- | --- |
| 1 | Non-admin upgrade refused | `tests/billing-gate.test.mjs` | ✅ PASS |
| 2 | Company A's checkout session can't change company B, metadata ignored | `tests/billing-gate.test.mjs`, `tests/stripe-billing.test.mjs` (source + narrow-lookup tests) | ✅ PASS |
| 3 | Same Stripe event twice changes the plan once | `tests/billing-gate.test.mjs` | ✅ PASS |
| 4 | Older event after newer does not undo it | `tests/billing-gate.test.mjs`, `tests/stripe-billing.test.mjs` | ✅ PASS |
| 5 | 20 concurrent calls cannot pass the limit | `tests/workers/unit/company-usage.vitest.ts` (real Durable Object) | ✅ PASS |
| 6 | Cancellation stops queued report work at the next run-time check | `tests/billing-gate.test.mjs` (guard) + the Workflow's pre-publish check | ✅ PASS |

Gates: `npm run typecheck` exit 0, `npm test` 129 tests / 126 passed / 3 skipped, `npm run test:workers` 59 passed, `check:architecture` PASSED.

Deployed: `learn-mcp-step-20` Worker version `1024feaa-2598-473c-b47e-56d547dc7ac8` on 2026-12-08.


## 6. How to Run / Test

**Connect in claude.ai**

1. Settings → Connectors → Add custom connector.
2. URL: `https://learn-mcp-step-20.alishazehra645.workers.dev/mcp`.
3. Sign in, choose your company, approve the scopes (you see `mcp`, `sales:read`, `sales:write`).

**Connect in ChatGPT**

1. Enable developer mode / Plugins, then add a custom MCP server.
2. Same URL, then complete the OAuth sign-in in the browser.

**Local development**

```bash
cd step-20-billing-and-distribution
npm install
npm run dev          # local Worker; needs .dev.vars with local connection strings
npm test             # Node test suite
npm run test:workers # Vitest inside the Workers runtime
npm run typecheck
npm run check:architecture
```

**Test prompts**

- "How did we do this month?" → KPI card (`get_sales_overview`).
- "Show monthly revenue for the last six months" → bar chart (`get_sales_summary`).
- "List our customers" / "Show the last orders" → data tables.
- "Find a comfortable chair for office work" → `find_products`.
- "What is our discount policy?" → `search_sales_policy`.
- "What is my plan?" → `get_my_plan` plan card.
- "Upgrade me to Pro" → Checkout link (test card `4242 4242 4242 4242`).

Remember: widgets, skills and the model never decide who has paid; the server does, on every call.

## Reflection

Step 20 was where Stockroom stopped being a school project and started feeling like a real product someone could actually pay for.

The hardest part was not Stripe. It was accepting that "the model will behave" is not a billing strategy. If the plan check lives in a widget, in a skill, or in a tool description, a direct call can skip it. The check has to live on the server, on every call, against that company's real usage. Writing the `CompanyUsage` Durable Object named by `org:<orgId>` finally made that click for me - one company, one counter, serialized, so 20 concurrent calls cannot sneak past the limit.

The second hardest part was the webhook. I had to learn to trust nothing from the client or from Stripe metadata. The only safe source is the stored checkout session / subscription record we created ourselves. And an event ID has to be recorded, otherwise the same `checkout.session.completed` twice would apply the upgrade twice. The version guard was the same lesson again: an older event arriving late must never undo a newer one.

What surprised me: cancelling was harder than upgrading. Upgrading is one happy path. Cancelling has to stop queued report work at the next run-time check, otherwise a cancelled company keeps getting work it no longer pays for.

What I will do differently next time: I will design the plan limits from cost first - what does one call, one report, one user actually cost to run - and only then pick the price. In this step I did that backwards at first, picking Pro $19 / Team $49 and then checking if the limits made sense.

What I will learn next: How to run a real launch - privacy policy, terms, test account, screenshots, and a directory listing - without leaking customer data in the demo, and how to handle refunds and failed payments without breaking a company's access by mistake.
