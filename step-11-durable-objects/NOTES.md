Live MCP URL: https://learn-mcp-step-11.step-11-durable-objects.workers.dev/mcp

# Step 11: Per-User State with Durable Objects

## Delivery summary

Stockroom's sales server now keeps each signed-in user's short-lived, strongly consistent state in a Cloudflare Durable Object. The `/mcp` handler remains stateless and uses `createMcpHandler`; business records continue to live in Neon.

The `UserState` object is named from the verified company and user IDs as `org:<orgId>:user:<userId>`. Tool input cannot select another user's object.

## Draft order workflow

- `add_to_draft` adds a product and quantity to the signed-in user's draft. Repeated product lines are combined.
- `view_draft` returns the current draft, and `clear_draft` removes it.
- `submit_draft` accepts a customer ID, validates the draft through the existing order logic, and saves the order to Neon. The draft is cleared only after the save succeeds.
- Each draft has a stable ID stored with its Neon order. A retry after a lost response returns the saved order instead of creating a duplicate.
- A Durable Object alarm removes a draft that has not changed for 24 hours. Each draft change refreshes the alarm.

## Write protection

Every write tool checks the per-user Durable Object counter before doing work. It allows up to 20 write calls in a rolling 60-second window. Further calls return a `RATE_LIMITED` tool error with the retry time and a clear instruction not to retry sooner; the limit is enforced in the tool result rather than as HTTP 429.

## Neon and Hyperdrive verification

The original Step 11 Hyperdrive origin targeted the empty `neondb-step-11` database, where the `products` table was absent. Hyperdrive now routes `SHARED_DB` to `neondb` and `ENTERPRISE_DB` to `enterprise_acme`, with query caching disabled and the connector roles configured. Read-only checks confirmed that both databases contain a `products` table.

No D1 or Neon migrations were run for this correction.

## Deployment and checks

- Worker: `learn-mcp-step-11`
- Deployment version: `47f7e610-dd51-4030-a44d-a307e4ee85d5`
- Deployment command: `npx wrangler deploy --env=""`
- Durable Object binding: `USER_STATE` -> `UserState`
- Prior local verification: 54 tests passed, 0 failed; 3 Neon integration tests were skipped because Step 11's local Neon connection values were placeholders.
- Neon metadata check: `products` is present in both configured databases.

## Architecture decisions

- Use one `UserState` Durable Object per verified company and signed-in user so each user has isolated, strongly consistent state.
- Call object methods through Durable Objects RPC rather than a `fetch` handler; `/mcp` stays stateless.
- Check the write rate limit before running each write tool so a rejected call does not perform its requested action.
- Re-schedule the 24-hour alarm whenever the draft is written or changed; clear it when the draft is removed or submitted.
- Reuse the existing `createOrderForTenant` order logic when `submit_draft` saves to Neon.
- Keep per-user workflow state in the Durable Object: the draft, rate-limit timestamps, and the small last-submission receipt used for retry idempotency. Neon remains the source of truth for order records.

## Live test

- **TEST-001 (Claude):** Created `TEST-001`; draft `caee9a1b` persisted across chats, then was cleared and returned `null`.
- **TEST-001 (Claude):** draft `caee9a1b` persisted across chats, then was cleared and returned `null`.
- **TEST-001 (ChatGPT):** draft `71763ed3` persisted across chats, qty 1 -> 2 combined.
- **Rate-limit (ChatGPT):** 21st write call returned `RATE_LIMITED`, retry after [YAHAN TIME LIKHNA].
- **Submit (ChatGPT):** draft submitted, Neon order `[YAHAN ORDER ID LIKHNA]` created, draft cleared.

Practice answers: 1 A, 2 D, 3 B, 4 C, 5 B, 6 D, 7 A, 8 B, 9 C, 10 C

What I learned: Durable Objects give each verified user strongly consistent state, while Neon remains the source of truth for business orders.
What was hard and how I got past it: The server was connected to an empty Neon database. I compared the Hyperdrive origin with read-only table checks, then routed each binding to the populated database using its connector role.
What I will learn next on my own: I will practise tracing a tool failure across authentication, tenant routing, Hyperdrive and Neon before changing production configuration.
