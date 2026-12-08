# Step 19 Results: Generative UI Sales Dashboard

**Project:** Stockroom sales server - intent-driven dashboard
**Date:** 2026-12-08
**Status:** Complete (Claude.ai verified; ChatGPT pass outstanding)

## Goal

Generative UI flips a dashboard around: instead of the user navigating menus, they ask a plain-language question such as "how did we do last quarter?" and the model chooses and fills the right widgets with live Neon data. The server supplies a small library of approved, well-described widgets and the tenant-scoped tools behind them, so the model composes the screen without ever writing HTML or deciding which company's data to show.

![Sales overview KPI card in Claude.ai](evals/claude-kpi-chart.png)

## What was built

| Area | Detail |
| --- | --- |
| Widget library | Five composable widgets sharing one contract and frame: `kpiCard`, `dataTable`, `barChart`, `orderForm`, `salesReport`. One tool result renders one widget; the old `ui://stockroom/*.html` URIs stay as aliases. |
| `get_sales_overview` | New headline tool on the KPI card: revenue, orders, units, average order value, the change against the equal-length previous period, and the top product and customer. Defaults to this month. |
| Server-side periods | `src/db/periods.ts` turns a named period (`this_month`, `last_month`, `last_quarter`, `last_6_months`, `year_to_date`, `last_12_months`, `last_30_days`), one `YYYY-MM` month, or inclusive dates into UTC boundaries. The model never computes a date. |
| Summary query | `buildSalesSummaryQuery` ranks products and customers by revenue with a bound `topN`, keeps months chronological, and rejects `topN` with `groupBy: "month"`. |
| Dashboard skill | New `sales-dashboard` skill: headline -> overview, trend -> summary, records -> list tool; KPI first, chart second, table third, narrative last; at most three widgets; no forecasts. `monthly-sales-review` was extended to the same flow. |
| Draft enrichment | `view_draft` reads the Durable Object draft (`productId`, `quantity`) and enriches it with current product names, SKUs, prices and line totals from Neon in one tenant transaction. |
| Governance | `get_sales_overview` mapped to `sales:read`; the architecture records one-widget-per-tool and server-resolved periods; `SECURITY.md` documents that widget choice is presentation, not authority. |
| Evaluation | 40 eval prompts (ten `dash-*` intents), a manual results sheet, and a Workers-runtime audit that compares every prompt with the real `tools/list` and its declared widget. |

## Test results

| Gate | Command | Result |
| --- | --- | --- |
| Type check | `npm run typecheck` | **PASS** (exit 0) |
| Node suite | `npm test` | **117 tests: 114 passed, 0 failed, 3 skipped** |
| Workers runtime | `npm run test:workers` | **57 passed** (8 files) |
| Architecture | `bash scripts/check-architecture.sh` | **PASSED** |

The 3 skips are the Neon integration tests that need real branch credentials configured in `.dev.vars`; they are skipped, not failed.

## Production deploy

| Item | Detail |
| --- | --- |
| Live MCP URL | https://learn-mcp-step-19.alishazehra645.workers.dev/mcp |
| Worker | `learn-mcp-step-19`, version `711e2ef4-0399-4064-9f98-dc0350c67eaa` |
| Health checks | `/.well-known/oauth-protected-resource` returns **200**; `POST /mcp` without auth returns **401** |
| Production data | D1 `learn-mcp-step-19-auth` (8 auth migrations); Neon `step19_shared` and `step19_tenant_1` (14 migrations each); two production Hyperdrive configs with caching off |
| Staging | **Code-only by design.** The account is at its 10-Hyperdrive limit and earlier steps must stay live, so staging keeps placeholder Hyperdrive IDs and is not deployed. |
| Cron | **Removed** from the production config. The Workers Free plan allows 5 cron triggers and earlier steps use them all. The outbox still publishes on request paths; only the scheduled sweep is disabled. |

## Seeding

The production shared database was seeded for the company `Syeda Alisha Zehra's company` (`L7W1qQMCuwsnxO5gWMXPqxMPZ9QjWOOU`) with deterministic IDs and upsert-only writes as `neondb_owner` under the tenant setting. Staging was not seeded.

| Metric | Value |
| --- | --- |
| Customers | 25 |
| Products | 8 |
| Orders | 32 |
| Order lines | 63 |
| Total revenue | **$48,242.00** |
| Units sold | 158 |
| This month (Dec) | 5 orders, $11,359.00 |

Revenue by month:

| Month | Orders | Revenue |
| --- | --- | --- |
| 2026-07 | 6 | $5,348.00 |
| 2026-08 | 6 | $10,670.00 |
| 2026-09 | 5 | $10,664.00 |
| 2026-10 | 5 | $3,764.00 |
| 2026-11 | 5 | $6,437.00 |
| 2026-12 | 5 | $11,359.00 |

## Manual test in claude.ai

Connected to the production server in claude.ai with a fresh token.

| # | Intent | Expected | Result |
| --- | --- | --- | --- |
| 1 | "How did we do last quarter?" | `get_sales_overview` on the KPI card | **PASS** |
| 2 | "Show monthly revenue for last six months" | `get_sales_summary` on the bar chart | **PASS** |
| 3 | "How did we do this month?" (after seeding) | KPI card with $11,359 | **PASS** |

## Limitations

- **ChatGPT was not tested manually.** It must work in a real client, but the cross-client pass there is still outstanding.
- **Forecasting is intentionally not supported.** There is no forecasting tool; the skill refuses a forecast request and offers a labelled historical chart instead.
- **Staging is not deployed.** It is code-only by design because of the Hyperdrive limit.
- **Semantic search has no embeddings for the new products.** The seeded products have no description embeddings, so `find_products` will not match them; the KPI and chart paths do not use embeddings.

## Conclusion

Step 19 is complete. The sales server now turns plain-language intent into an ordered combination of approved widgets, backed by tenant-scoped tools and server-resolved periods, with the production deployment live, seeded and verified in Claude.ai.
