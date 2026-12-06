Live MCP URL: https://learn-mcp-step-13.step-11-durable-objects.workers.dev/mcp

## Step 13 — Durable Sales Reports with Workflows — DONE

What was built:

* `generate_sales_report` Workflow to run a one-year sales report as a durable job
* `start_sales_report` tool creates a run for the signed-in user, sends the Step 7 tenant envelope as Workflow parameters, and immediately returns the run ID
* `get_report_status` tool checks only runs in the selected company and returns the current step, error, Workflow status, and published report summary
* `approve_report` tool lets a company admin approve a waiting report
* Report summary includes totals by month, product, and customer

Live Testing — Claude.ai:

* Orders processed: 5
* Units: 83
* Revenue: $4,390
* Approval completed and report published
* Demotion during a live run was not tested: this company has one admin and no invite tool to add another test admin

## Architecture decisions

* The `start_sales_report` request creates a Neon report row keyed by the Workflow run ID, then creates the Workflow with the verified tenant envelope (`orgId`, `userId`, `requestId`). The tool returns without waiting for the job to finish.
* `generate_sales_report` reads the prior year of orders in keyset-paginated pages through the tenant router. Tenant scope and Neon row-level security apply to each page read.
* The Workflow aggregates order totals by month, product, and customer, then saves the summary on the report row using the run ID as the idempotency key.
* The Workflow waits for a `report_approval` event with a 7-day timeout. An admin approval sends the event; it does not publish the report directly.
* Immediately before publishing, the Workflow re-checks that the approver is still an admin and the report starter is still a member of the company. If either check fails, the run is refused and the report is not published. Approval logic is enforced again at the consequential publish step.
* `get_report_status` looks up the run using both the selected company ID and run ID. Published summaries come from the tenant-scoped Neon `reports` row and are returned as readable text and structured content.
* The `reports` table has forced tenant row-level security. The Worker has its own `learn-mcp-step-13-sales-reports` Workflow binding.

## Verification

* `npm run typecheck` passed.
* `npm test` passed: 60 passed, 0 failed, 3 skipped. The skipped checks require a separate development Neon branch.
* Neon migration `0008_sales_reports` was applied. The `reports` table and forced tenant RLS policy were verified in Neon.
* `/sign-in` returned HTTP 200 and unauthenticated `/mcp` returned HTTP 401 after deployment.
* Claude.ai completed a live report and approval with 5 orders, 83 units, and $4,390 revenue.

## Database and deployment

* Worker: `learn-mcp-step-13`
* Live MCP URL: https://learn-mcp-step-13.step-11-durable-objects.workers.dev/mcp
* Workflow: `learn-mcp-step-13-sales-reports`
* Latest deployment version: `87d3a153-4aef-4602-b6ad-742f5035639c`
* Deployment command: `npx wrangler deploy`

## Practice

Practice: 1 C, 2 B, 3 A, 4 D, 5 B, 6 B, 7 A, 8 C, 9 D, 10 C

## Reflection

- What I learned: Workflows se long report job durable steps me chalta hai, crash ke baad bhi resume hota hai, approval ka wait bina CPU jalaye hota hai.
- What was hard: get_report_status me summary dikhana hard tha, pehle sirf Published aata tha. Codex ke saath fix kiya aur Claude me 5 orders / 83 units / $4,390 wala live test pass hua.
- What I will learn next: Workflow timeout / retry ko dashboard me dekhna aur step 14 ka standard MCP Tasks.
