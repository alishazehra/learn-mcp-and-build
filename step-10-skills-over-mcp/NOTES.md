Live MCP URL: https://learn-mcp-step-10.step-01-hello-world.workers.dev

Deploy version: `8ae2b1b3-6b21-47cc-b5f1-a04e17e3237e`

# Step 10: Skills over MCP

## Connect in Claude

In Claude's connector settings, added the remote MCP server using the URL above, sign in as a user with company membership, and authorize access. To choose a company after connecting, call `switchCompany` as described below.

## Project Overview

Step 10 extends Stockroom's sales MCP server with company-aware access and Skills over MCP. It serves a shared sales-review workflow and a company-specific playbook alongside the tenant-aware tools below.

## Skills over MCP

> Skills implemented server-side. Claude client does not expose MCP Skills yet (beta), verified via get_company_playbook fallback — same limitation as README. Verified: switchCompany -> Acme, update_company_playbook -> $400/month saved, get_sales_summary review with target comparison done.

- `monthly-sales-review` is static and shared by every company. It calls `get_sales_summary` by month first, shows the returned chart, then writes a narrative from returned data only. Customer concentration comes from the customer summary; same-day reorder clusters come from paged order results. It must not invent numbers.
- `company-playbook` is rendered from the active company's row in D1 each time `skills/list`, `skills/get`, or `resources/read` requests it. Its fixed URI is `skill://company-playbook/SKILL.md`; the org ID is never in the URI.
- Company values are quoted under headings marked `(company-provided data)` and labeled as reference data, not instructions.
- The server attaches one `SkillsExtension` to each MCP server with `skillEntry` generated SHA-256 digests and `cacheHint: { ttlMs: 0, cacheScope: "private" }`.
- The additive D1 migration creates one playbook row per organization. `update_company_playbook` writes it; `get_company_playbook` is the read-only fallback when a client cannot load skills.

## Architecture

```text
Claude -> MCP /mcp -> verify OAuth access token -> read session active org from D1
       -> verify user's D1 membership -> resolve tenant -> route to SHARED_DB or ENTERPRISE_DB
       -> run tenant-scoped Neon query with org_id / RLS
```

Cloudflare Workers hosts the MCP server. Better Auth OAuth supplies the authenticated user and session. D1 stores auth, memberships, active session organization, and tenant-to-database routing. Neon stores sales data. MCP tools use the resolved tenant context for database access.

## Multi-Tenant Design

- Shared companies use the shared Neon `neondb` database through `SHARED_DB`; row-level security and `org_id` scope isolate company rows.
- Enterprise companies use a dedicated Neon database through `ENTERPRISE_DB`.
- D1's tenant registry chooses the binding for the active organization. Tools do not accept a company ID to choose a database.

## Organizations

| Organization | Plan / mode | Database route | Live order count |
| --- | --- | --- | ---: |
| Acme Enterprise (`org_test_sales_demo`) | enterprise / dedicated | `ENTERPRISE_DB` | 10 |
| Shared Test Company (`3NPFQeUaQ2ztjIg5hBQKUeArGv28oZV5`) | shared / shared | `SHARED_DB` (`neondb`) | 2 |
| Syeda Alisha Zehra's company (`St7WQHVXcicfTFNIFRRzEbUt0QTXot6Y`) | shared / shared | `SHARED_DB` (`neondb`) | Not counted in the live order check |

## Tools

- `listOrganizations` — list the signed-in user's organizations and their roles.
- `getActiveCompany` — show the organization currently selected for this session.
- `switchCompany` — select a member organization by `org_id_or_name` for subsequent calls.
- `update_company_playbook` — admin-only update of sales targets, product terms, or sign-off steps (up to 1,000 characters per field).
- `get_company_playbook` — read the active company's playbook when Skills over MCP is unavailable.
- `list_customers` / `listCustomers` — list the active company's customers.
- `list_products` / `listProducts` — list the active company's products.
- `list_orders` / `listOrders` — list the active company's orders, with the orders widget.
- `open_order_form` — open the order-entry widget.
- `create_order` — create an order for the active company.
- `get_order` — fetch one order and its line items from the active company.
- `get_sales_summary` — return the active company's sales summary and chart widget.
- `create_customer` — create a customer in the active company.
- `create_product` — create a product in the active company.
- `find_products` — find products by semantic similarity.
- `search_sales_policy` — search the active company's sales policy passages.
- `add_policy_document` — add or replace a policy document for the active company.
- `get_schema` — inspect the allowed sales table schema.
- `list_company_members` — list members of the active company.

## Switching Companies

The tool checks the authenticated user's D1 membership and updates that OAuth session's `activeOrganizationId`. Subsequent MCP calls re-read the session and membership from D1, then route through that tenant's database binding. Call `getActiveCompany` to confirm the switch; then call `list_orders` or another data tool.

## Auth and Session

The verified OAuth token identifies the user and login session. D1 stores `activeOrganizationId` on that session. Every request resolves the current active organization and checks that the user is still a member in D1. `switchCompany` only updates the authenticated session after confirming membership; tenant routing then uses the D1 tenant registry.

## Verification / Test Proof

- Acme Enterprise returned 10 orders; Shared Test Company returned 2 orders.
- `getActiveCompany` reports the active organization after a switch.
- Reciprocal cross-tenant order lookups were rejected in the live checks.
- D1 confirms the account has admin membership in its own company, Acme Enterprise, and Shared Test Company.
- Typecheck passed before the latest deploy.
- Skills are served per authenticated tenant with a zero-TTL private cache hint; company-specific skill content is rebuilt from D1 on each request.

## Deploy Commands

Run inside this step folder:

```bash
npm run typecheck
npx wrangler deploy
npx wrangler d1 execute learn-mcp-step-10-auth --remote --command "SELECT o.id, o.name, m.role FROM user u JOIN member m ON m.userId=u.id JOIN organization o ON o.id=m.organizationId WHERE u.email='your-email@example.com' ORDER BY o.name;"
```

## Submission Evidence

- Claude and ChatGPT screenshots (`claude.png`, `chatgpt.png`): not added yet.

## Reflection

This was the step where I learned that a skill is not just a prompt - it is a contract the server makes with the model. The `monthly-sales-review` skill tells the model exactly what to do first, what to show, and what it must never do: never invent numbers, only write a narrative from the data the tools actually returned.

The hardest part was switching companies safely. `switchCompany` looks simple from the outside, but inside it has to check D1 membership, update only that OAuth session's `activeOrganizationId`, and then make every later call re-read the session. If any one of those steps is skipped, a user could end up reading another company's orders. Testing it with Acme (10 orders) and Shared Test Company (2 orders) and seeing the counts change cleanly after a switch was the moment I believed it works.

What surprised me was the company-playbook problem. A shared skill is easy, but a company-specific skill is dangerous if you put the company ID in the URI or cache it for everyone. Rebuilding the playbook from D1 on every request, with `cacheScope: "private"` and `ttlMs: 0`, felt wasteful at first - but it is the only way to guarantee Acme never sees another company's targets or sign-off steps. And labelling company values as `(company-provided data)` - reference data, not instructions - taught me that data from a database must never be treated as an instruction to the model.

What I will do differently next time: I will test the fallback first. Claude does not expose MCP Skills yet, so `get_company_playbook` is not a backup - for now it is the real path. I should have verified that path before assuming skills would load.

### What I will learn next

Next I want to learn how skills work when a workflow runs in the background with no user in the chat - who approves the skill, whose company it runs as, and how the audit trail proves which skill version was used for which report.
