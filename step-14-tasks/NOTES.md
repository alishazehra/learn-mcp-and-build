**Live MCP URL**= https://learn-mcp-step-14.step-11-durable-objects.workers.dev/mcp

# Step 14: Tasks

## What this step does

`generate_sales_report` starts the sales report as an MCP Task backed by a Cloudflare Workflow. A client can check progress with `tasks/get`, cancel with `tasks/cancel`, and receive the finished report as the task result. For an 18-month report, the task pauses at `input_required` until the user confirms through `tasks/update`. The TaskStatus widget shows progress and confirmation controls. Fallback tools are available for clients without Tasks support: `start_sales_report`, `get_report_status`, `confirm_sales_report_task`, and `cancel_sales_report`.

## Architecture decisions

- The task ID is the Workflow instance ID (`runId`), so the task handle points to the durable job.
- Every task report lookup is scoped to the verified company. A lookup outside that company returns the same not-found response as a missing task. `tasks/update` also checks that the caller is the task starter and still belongs to the company.
- `tasks/get` maps Workflow state to task state: a running job is `working`; a Workflow waiting for input or a report awaiting confirmation is `input_required`; completion is `completed`; errors are `failed`; termination or a cancelled report is `cancelled`.
- Progress comes from the Workflow-backed report status. Cancellation terminates the Workflow, then records the report as cancelled.

## Verification

- `node --test tests/sales-reports.test.mjs`: **7 passed**. The tenant-isolation test checks company-scoped report lookup and the shared not-found contract for foreign and missing tasks. This is unit-test evidence; live Company A/B calls were not done because bearer tokens were unavailable.
- `npm test`: **65 passed, 0 failed** in the full suite.
- Authority at run time: the user was removed while the 18-month task waited for input, and the task was cancelled. This authority test was completed before these notes were written.
- The 18-month path pauses for `input_required`; `tasks/update` validates the task and starter, rechecks current membership, and sends the confirmation event to the Workflow. The unit suite covers task support and fallback confirmation, but does not record a separate live client round trip for this path.
- Claude manual check: the report reached `Published`. No screenshot or transcript of that check is saved in this folder.

## Reflection

I learned how an MCP Task can expose progress from a durable Workflow.
The hardest part was keeping task access tied to the right company; I checked the scoped lookup and its missing-task response.
Next I will learn how to test the same task flow across clients.
