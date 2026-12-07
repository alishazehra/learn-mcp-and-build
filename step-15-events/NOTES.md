Live MCP URL: https://learn-mcp-step-15.alishazehra645.workers.dev/mcp

## What I built

A deployed Step 15 MCP server for Stockroom. It records `order.created` and `sales.threshold_reached` events, starts a sales-report Workflow for threshold events, and exposes the events and report status through MCP tools.

## Architecture

- Cloudflare Worker serves the remote MCP endpoint and sales tools.
- `list_recent_events` provides the event-history fallback because Claude did not expose native Events in this setup. `show_event_report` opens the threshold event?s report task; `approve_report` handles admin approval.
- Events and reports are scoped by company `org_id`. Tenant-isolation tests passed as part of the suite: 66 passed, 0 failed, 3 skipped.
- The sales-report Workflow reads the report period, saves the report, waits for admin approval, rechecks current membership and admin role before publishing, then publishes.
- Workflow instances can be inspected operationally with Wrangler?s workflow commands.

## How Events Work

Creating an order writes its business events to the database outbox. The publisher sends eligible events to the Cloudflare Queue; the consumer handles `sales.threshold_reached` and starts the sales-report Workflow with the event ID as its stable task ID. The report task can be inspected through `show_event_report`. Publication waits for an admin approval and a fresh membership check.

The recovered report task `6545ec41-0568-4289-8bfd-ff836e10b2e1` used the same ID as its event. Its report period was 2025-12-06 to 2026-12-06: 4 orders, 4 units, $40.00 revenue, Test Product (`TEST-001`), and Test Customer. The report is published.

## How to Test

- Run `npm run typecheck` and `npm test` from this step folder.
- In the connected MCP client, call `list_recent_events`, pass a threshold event ID to `show_event_report`, and use `approve_report` as a current company admin.
- Confirm events and report data stay within the selected company. The test suite result for this revision was 66 passed, 0 failed, 3 skipped.

### Practice Questions

**Q1: Describe one failure mode you handled in Step 15.**

A recovered request ID was not a UUID, but the Workflow schema required a UUID, so the Workflow errored immediately. I changed the schema to accept bounded string IDs and added a regression test.

**Q2: Why use a separate event schema instead of reusing the task schema?**

Events are immutable facts such as `order.created`; tasks hold mutable Workflow state such as queued, awaiting approval, and published. Separate schemas keep history distinct from current state and support replay and audit.

**Q3: Why does publication recheck membership before publishing?**

A user?s role can change after approval. Rechecking membership prevents a removed user or demoted admin from publishing and ensures the approver is still a current admin.

### Submission checklist

- [x] Live Worker URL recorded above; tenant-isolation tests passed.
- [ ] Add `claude.png` and `chatgpt.png` to this folder, showing the `list_recent_events` fallback and published report.
- [ ] Add the project defence video link (up to five minutes): **[add defence video link]**.
- [ ] Sync the fork, commit and push the step, create and push the `step-15-done` tag, and submit or update the bootcamp form.

## Screenshots

`claude.png` and `chatgpt.png` belong in this same folder and should show the `list_recent_events` fallback and the published report. They are not currently present in the workspace; add the client screenshots before submission.

## Reflection

I learned that Claude did not expose native Events in this setup, so the `list_recent_events` fallback is needed.
The hard part was a request-ID validation mismatch; I fixed it by accepting bounded strings and adding a regression test.
Next I will learn more about durable Workflow recovery; admin approval and a fresh membership check make publication safer.
