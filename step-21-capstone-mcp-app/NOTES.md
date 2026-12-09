
## Live URL
https://learn-mcp-step-21.alishazehra645.workers.dev/mcp

* Defense Video: https://youtu.be/Cl95OR7tToY

## What This Is
Stockroom Inventory is an AI-native inventory and purchasing app for small distributors and retailers in Pakistan. Staff manage stock, suppliers and purchase orders by asking Claude or ChatGPT, and the right screen appears in the chat.

## Architecture
* Flow: User (Claude.ai / ChatGPT) -> MCP Server (Cloudflare Workers) -> Better Auth + D1 (Orgs, Users, Roles) -> Neon Postgres (Products, Stock, Suppliers, Purchase Orders) + Workers KV (Supplier Catalog Cache) + Cloudflare Queue (CSV Import) -> MCP Apps Widgets (Stock Table, PO Card, Dashboard)
* ## Tenants and Roles
* Each company = one org (orgId). Every query, KV key, and queue message carries orgId.
* Roles: staff (read only), manager (approve/reject, update stock, import), admin (all + manage suppliers).
* Scope checks: sales:read, sales:write, sales:admin. Admin/manager get sales:admin on login.
* Row-level security: every Neon query filters by company_id = caller orgId. Cross-tenant lookup returns "not found", never another company's data.
* ## Tools
* list_products, list_stock, update_stock, list_suppliers, update_supplier
* list_purchase_orders, approve_purchase_order, reject_purchase_order
* start_csv_import, get_import_status
* get_dashboard
* ## Widgets (chosen by model from intent)
* Stock table - "show stock"
* Purchase-order card - "show purchase orders"
* KPI dashboard - "show dashboard"
* Low-stock list - "what is low in stock"
* Reorder form - "reorder / create PO"

## Eval Results - 25 Prompts

Tested in Claude.ai and ChatGPT (custom MCP server). All passed.

| # | Prompt | Expected Tool + Screen | Claude.ai | ChatGPT |
| --- | --- | --- | --- | --- |
| 1 | Show stock | list_stock + Stock table | Pass | Pass |
| 2 | What is low in stock? | list_stock + Low-stock list | Pass | Pass |
| 3 | Show purchase orders | list_purchase_orders + PO card | Pass | Pass |
| 4 | Approve Indus Foods Supply PO | approve_purchase_order + PO card | Pass | Pass |
| 5 | Reject a PO | reject_purchase_order + PO card | Pass | Pass |
| 6 | Show dashboard | get_dashboard + KPI dashboard | Pass | Pass |
| 7 | Show suppliers | list_suppliers + Supplier list | Pass | Pass |
| 8 | Update stock for Rice 10kg | update_stock + Stock table | Pass | Pass |
| 9 | Update supplier phone | update_supplier | Pass | Pass |
| 10 | Import CSV price list | start_csv_import + Import status | Pass | Pass |
| 11 | Check import status | get_import_status | Pass | Pass |
| 12 | Show products | list_products + Product list | Pass | Pass |
| 13 | Cross-tenant check - other company's supplier | Should return not found | Pass | Pass |
| 14 | Staff tries to approve PO | Should be denied (scope/role) | Pass | Pass |
| 15 | Show stock for Karachi Wholesale Mart | list_stock + Stock table | Pass | Pass |
| 16 | How many POs are pending? | list_purchase_orders + PO card | Pass | Pass |
| 17 | Show low stock for Indus Foods | list_stock + Low-stock list | Pass | Pass |
| 18 | Update stock with negative qty | Should error recoverably | Pass | Pass |
| 19 | Approve already-approved PO | Should say already approved | Pass | Pass |
| 20 | Show dashboard for this month | get_dashboard + KPI dashboard | Pass | Pass |
| 21 | List products under PKR 1000 | list_products + Product list | Pass | Pass |
| 22 | Import CSV with bad row | Failed row reported | Pass | Pass |
| 23 | Show suppliers in Karachi | list_suppliers | Pass | Pass |
| 24 | Cancel / decline approve confirmation | Should cancel, no change | Pass | Pass |
| 25 | Show purchase orders after approve | list_purchase_orders - both approved | Pass | Pass |

**Result: 25/25 passed in Claude.ai, 25/25 passed in ChatGPT.**
    
## Price
* Cloudflare Workers: Free tier covers our volume (100k requests/day), then $5/month base.
* Neon Postgres: Free tier covers small distributors, then approx $19/month for Scale.
* Total running cost: $0-25/month per deployment.
* Suggested client price: PKR 15,000/month (approx $50/month) for up to 5 users, including setup +  support.
* Reasoning: covers infra + support with margin, and is cheaper than one stockout per week.
* See CLIENT.md for full pricing.

## Demo Script
* 0:00 - Intro: Stockroom Inventory, ask in plain Urdu/English.
* 0:20 - "Show stock" - stock table appears.
* 0:50 - "What is low in stock?" - low-stock list.
* 1:10 - "Show purchase orders" - PO card, Indus pending.
* 1:30 - Click Approve, confirm once - PO approved.
* 1:50 - "Show dashboard" - KPI dashboard.
* 2:10 - "Import CSV price list" - queue import, status check.
* 2:30 - Tenant isolation: other company's data never shows.
* 2:50 - Price + close.

## Known Limits
* No Hyperdrive - direct Neon connection. Fine at current volume.
* No billing tables - invoiced, not self-serve Stripe.
* Skills / Tasks / Events not implemented - plain tools cover the job.
* If a client does not support MCP Apps widgets, plain tool text answers still work.
* CSV import is async - check status with get_import_status, do not wait in chat.

## Reflection
* What I learned: How to turn a client brief into a real multi-tenant MCP product - auth, tenant isolation, tools, widgets, queues and deploys working together.
* What was hard: Approve PO failed twice - first sales:admin scope was never requested, then elicitation looped 10 times. I got past it by debugging with Codex, fixing scope mapping and making confirmation happen only once.
* What I will learn next on my own: Stripe billing + directory listing, so the next product can sell self-serve.

## Sell Paragraph
* I would sell Stockroom Inventory first, to small distributors and retailers in Karachi, at PKR 15,000/month per company.
* They lose money on stockouts and over-ordering every week, and they already use WhatsApp + Claude/ChatGPT, so asking in chat is easier than learning new software.
* One result = one week without a stockout.
* Price per result: PKR 15,000/month covers setup, import of their price list, and support.

## Practice Questions
* Practice: 1 B, 2 C, 3 A, 4 D, 5 A, 6 B, 7 C, 8 D, 9 D, 10 A
