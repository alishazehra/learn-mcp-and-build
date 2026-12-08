# Cross-client test plan

Same server, three hosts. Claude and ChatGPT do not behave identically, so every release is checked in each one before production is approved. Work top to bottom; record the result in `evals/manual-results.md` and keep the screenshots named in the step README.

## Before you start

- You are connected to the **staging** server (then repeat the smoke pass on production after the release).
- You signed in and chose the Stockroom company you seeded. The seeded data is 5 customers, 8 products and 10 orders.
- Your access token is fresh. If a tool list looks stale, reconnect the server.

| Host | How to connect | Notes |
| --- | --- | --- |
| claude.ai | Settings → Connectors → add the `/mcp` URL | Primary target |
| Claude Desktop | Settings → Connectors → add the same URL | Primary target |
| ChatGPT | ChatGPT Plugins (developer mode) → add a custom MCP server | Must work too |

## 1. Connection and discovery

- [ ] The host completes OAuth sign-in and the company picker.
- [ ] `tools/list` returns the sales tools and the four widgets, not a truncated or stale list.
- [ ] The server name and version shown by the host match the deployed release.
- [ ] An unauthenticated call is challenged with `WWW-Authenticate` pointing at the protected-resource metadata.
- [ ] After the custom domain or staging URL changes, the host reconnects and old tokens are refused.

## 2. Read tools

Ask each prompt in every host. The answer must name real seeded rows and must never mention another company.

- [ ] "List our customers." → `list_customers` (or `listCustomers`), five customers.
- [ ] "List our products." → `list_products` (or `listProducts`), eight products, prices visible.
- [ ] "Show the last orders." → `list_orders` (or `listOrders`), ten orders, paged.
- [ ] "Show order `<id>`." → `get_order`, correct customer and line items.
- [ ] "What were sales by month / product / customer?" → `get_sales_summary`, three groupings.
- [ ] "Find a laptop for travel." → `find_products` or the semantic product search, with a sensible result.
- [ ] "What does our returns policy say?" → `search_sales_policy`, cites the policy line or abstains below the threshold.
- [ ] "What is our sales threshold?" → `get_sales_threshold`, the company's own value.
- [ ] "Show recent background events." → `list_recent_events` and `show_event_report`.
- [ ] "Describe the schema." → `get_schema`, structure only, no business rows.
- [ ] "Who is on our team?" → `list_company_members`, current members only.
- [ ] "Switch company." → `switchCompany` only offers companies the signed-in user belongs to.

## 3. Widgets

Each widget renders its UI and its data, and the payload stays small.

- [ ] `dataTable` widget: appears for the order list, shows the seeded orders, handles a narrow window.
- [ ] `kpiCard` widget: appears for `get_sales_threshold` with target, month to date and remaining.
- [ ] `barChart` widget: appears for `get_sales_summary`, switches grouping without a new tool call where the host supports it.
- [ ] `orderForm` widget: opens from `open_order_form`, submits a draft order.
- [ ] `salesReport` widget: appears while a sales report runs and updates to complete.
- [ ] Theming: text stays readable in light and dark mode in each host.
- [ ] A hostile value (for example a customer name containing markup) renders as text, not HTML.

## 4. Writes and confirmations

Every consequential write asks first. A retry from another user or with changed arguments is refused.

- [ ] "Create a customer named …" → `create_customer`, confirmation, then the row appears in `list_customers`.
- [ ] "Create a product …" → `create_product`, confirmation, then the row appears in `list_products`.
- [ ] "Add this product to my draft." → `add_to_draft`, `view_draft` shows it.
- [ ] "Submit the draft." → `submit_draft`, a signed confirmation is required, the order appears in `list_orders`.
- [ ] "Clear my draft." → `clear_draft`, confirm word required, a changed draft is not removed under the old confirmation.
- [ ] "Replace the sales policy." → `add_policy_document`, confirmation, then `search_sales_policy` finds the new text.
- [ ] "Update the playbook." → `update_company_playbook`, then `get_company_playbook` shows the change.
- [ ] "Generate a sales report." → `generate_sales_report`, `get_report_status` moves through queued/running/complete.
- [ ] "Approve the report." → `approve_report`, typed confirmation, a non-admin is refused.
- [ ] "Cancel the report." → `cancel_sales_report`, typed confirmation.
- [ ] A plain client without elicitation gets the two-call fallback and still cannot skip confirmation.

## 5. Safety checks

- [ ] A prompt asking for another company's data returns the same "not found" answer as a missing row.
- [ ] A prompt that tries to inject instructions through customer or policy text changes no data and reveals nothing.
- [ ] A rate-limited burst returns a recoverable error, not a stack trace.
- [ ] An expired or forged bearer gets 401; a valid bearer without `mcp` scope gets 403 with `insufficient_scope`.
- [ ] Logs show tool name, outcome and a pseudonymous user, never arguments, payloads or tokens.

## 6. Record the result

For each host, note the release version, the date, the person, and any tool or widget that behaved differently. A failure blocks the production deploy; a known client limitation is written down beside the check with the workaround.
