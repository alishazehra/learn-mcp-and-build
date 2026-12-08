## Live MCP URL (Production)=  https://learn-mcp-step-19.alishazehra645.workers.dev/mcp

## What I Built

An intent-driven sales dashboard: the user asks a plain-language sales question, the model picks the right tools, and each tool result renders one approved widget with live Neon data.

- **Widget library (5):** `kpiCard`, `dataTable`, `barChart`, `orderForm`, `salesReport`, sharing one contract and frame. Old `ui://stockroom/*.html` URIs stay as aliases.
- **`get_sales_overview`:** headline KPIs (revenue, orders, units, average order value), the change against the equal-length previous period, and the top product and customer. Defaults to this month.
- **Server-side periods:** `src/db/periods.ts` resolves a named period, one `YYYY-MM` month, or inclusive dates into UTC boundaries. The model never computes a date.
- **Summary ranking:** products and customers rank by revenue with a bound `topN`; months stay chronological; `topN` is rejected with `groupBy: "month"`.
- **`sales-dashboard` skill:** headline -> overview, trend -> summary, records -> list tool; KPI first, chart second, table third, narrative last; at most three widgets; no forecasts.
- **Draft enrichment:** `view_draft` turns the Durable Object's `{productId, quantity}` into a table with current names, SKUs, prices and line totals from Neon in one tenant transaction.
- **Evaluation:** 40 prompts (ten dashboard intents), a manual results sheet, and a Workers-runtime audit that compares every prompt with the real `tools/list` and its widget.

## Architecture Detailed

```text
Client (claude.ai / Claude Desktop / ChatGPT)
  -> MCP endpoint  https://learn-mcp-step-19.alishazehra645.workers.dev/mcp   (Streamable HTTP, stateless)
  -> Worker (Cloudflare Workers, TypeScript)
       - OAuth + Better Auth: verifies the bearer, resolves user/company/role from the token and D1
       - Tenant router: chooses SHARED_DB or ENTERPRISE_DB, never from tool input
       - MCP server: tools, widget resources, skills
       - Durable Object UserState: drafts, rate limits, report confirmation state
       - Queue BUSINESS_EVENTS -> consumer -> Workflow SALES_REPORTS
  -> Hyperdrive (pooling + TLS)
  -> Neon Postgres (row-level security per company)
  -> D1 (auth, memberships, tenant registry)
```

| Layer | Job |
| --- | --- |
| Client | Chooses tools from their descriptions, renders the `ui://` widget resources, echoes `requestState` for confirmations. |
| MCP | JSON-RPC over Streamable HTTP; one tool result carries one widget. |
| Worker | Auth, tenant resolution, tool logic, widget serving, skills, rate limits. |
| Hyperdrive | Pooled, TLS connection to Neon; caching stays off so a tenant never sees another's cached rows. |
| Neon | Business records (customers, products, orders, policies, reports) under forced RLS. |
| D1 | Identities, memberships, roles, tenant registry, playbooks. |
| Durable Object | Per-user draft, request/write counters, sales-report confirmation. |
| Queue + Workflow | Outbox delivery and durable sales reports with waits and retries. |

## What I Practiced / Learned

- **Generative UI:** the model composes a screen from approved parts instead of a fixed dashboard; the skill decides the order, the server supplies the data.
- **One tool, one widget:** keeping the mapping simple made both the model's choice and the tests clearer.
- **Server-owned dates:** a period enum removes a whole class of model arithmetic errors.
- **Tenant context:** the company comes from the verified token, and every tool binds `tenant.orgId` first.
- **Testing in the Workers runtime:** real bindings and MCP calls catch what mocks hide.
- **Eval design:** a static audit of prompts against `tools/list` catches widget and tool mismatches even without API credits.

## Practice Q&A

From the step README's practice set (first eight).

**1. Which design lets the model build the right screen safely?**
**C.** A library of approved, well-described widgets the model can choose and combine. Open HTML generation is harder to keep safe, showing everything ignores intent, and a widget menu is navigation again.

**2. A widget asks for "sales for company 42". What should the server do?**
**D.** Ignore the company in the request and use the signed-in user's company. The company comes from the verified token, never from the widget.

**3. A product name containing `<script>` runs in a KPI card. What is the right fix?**
**A.** Render names as text with React, never as raw HTML. Changing stored data or stripping tags with a regex fixes the wrong layer.

**4. The dashboard works in Claude but ChatGPT uses one widget for everything. What first?**
**D.** Run the eval prompts in ChatGPT and fix the descriptions where it fails. Measure before rewriting everything.

**5. An order widget wants to submit orders without any server check. What is wrong?**
**C.** Visibility is not a permission; the server must check the role. The UI is never the boundary.

**6. A user asks for "pending imports and my draft order". Which sources?**
**B.** The import status in Neon and the draft in the user's Durable Object. Each widget reads the store that owns its data.

**7. A chart result sends every order for the quarter. What is the fix?**
**A.** Total on the server and send only what the chart needs. Paging or per-order trimming still sends too much.

**8. What does a `CLAUDE.md` line `@AGENTS.md` do?**
**B.** It imports the contents of `AGENTS.md` into the instructions Claude Code loads at session start.

## Eval Results

| Check | Result |
| --- | --- |
| `npm test` | 117 tests: **114 passed**, 0 failed, 3 skipped |
| `npm run test:workers` | **57 passed** (8 files) |
| `npm run typecheck` | PASS |
| `scripts/check-architecture.sh` | PASSED |
| Manual pass in claude.ai | KPI card **PASS**, bar chart **PASS**, this-month KPI **PASS** ($11,359) |
| Seeding (production) | 25 customers, 8 products, 32 orders, 63 lines, **$48,242** revenue, 158 units |

The automated eval (`npm run evals`) is skipped without Anthropic API credits, and the manual pass is the eval result. The static audit found and fixed 7 prompts that recorded no widget for tools that always attach `dataTable`, plus one headline prompt that contradicted the skill.

## Reflection + Next Steps

What I learned: how to turn a plain-language sales question into a small, ordered set of approved widgets, and why the server must own period boundaries and tenant context.

What was hard and how I got past it: the dashboard touched every layer at once - periods, widgets, permissions and evals. Fixing it in small pieces, with a static audit instead of a paid model run, kept each change verifiable.

What I will learn next on my own: how the same dashboard behaves in ChatGPT, and how to embed the seeded products so semantic search covers them.

Next steps:

- ChatGPT manual pass DONE - KPI + Bar chart PASS, screenshot in evals/chatgpt-kpi-chart.png
- Generate `bge-m3` embeddings for the newly seeded products so `find_products` can match them.
- Revisit staging when the Hyperdrive limit allows a real staging deployment.
- Keep the production cron documented as disabled; the outbox still publishes on request paths.
