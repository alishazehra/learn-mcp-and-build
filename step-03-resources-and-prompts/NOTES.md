# Step 03: Resources and Prompts

https://learn-mcp-step-03.step-01-hello-world.workers.dev/mcp

## What I built

The Step 02 notes server now exposes its notes as read-only MCP resources and provides one user-selected prompt. The four existing tools remain available: `list_notes`, `get_note`, `create_note`, and `delete_note`.

## Tools, resources, and prompt

- **Tools:** `list_notes` returns paginated note summaries; `get_note` retrieves a note by UUID; `create_note` saves a note; and `delete_note` removes one note by UUID.
- **Resources:** `resources/list` enumerates notes stored in KV. Each note has a `note://{id}` URI, and `resources/read` returns its title and note text as Markdown. Invalid and missing UUIDs return resource-not-found errors.
- **Prompt:** `summarize_notes` has an optional `tag` argument. Its instructions tell the model to use `list_notes`, `get_note`, and note resources. Notes have no formal tag field, so the prompt treats the tag as a topic to match against titles and content.
- **Notifications:** successful note creation and deletion publish a resource-list-changed notification. Notifications reach clients that have an open `subscriptions/listen` stream on the same handler; they are not a durable event history.
- **Storage:** the Worker uses the `NOTES` KV binding with the dedicated Step 03 namespace `learn-mcp-step-03-notes`. Step 02 retains its own namespace.

## Why prompts are rarely used, and how skills differ

Prompts remain part of MCP, but relatively few servers use them because they require a user to select a named prompt from the client. MCP skills provide reusable procedures that the model can discover and load when relevant, and are a better fit across clients. Step 10 covers skills over MCP.

## Verification

- `npm run typecheck` — passed.
- `npm test` — passed against the local Worker at `http://127.0.0.1:8787/mcp` and the deployed Worker at the URL above. Both runs checked all four tools, resource listing and reading using the singular URI, invalid and missing resource IDs, `summarize_notes` with and without a tag, absence of extra prompts, and create and delete notifications over open subscription streams.
- Remote KV isolation passed: a temporary note was created and read through Step 03, was absent from Step 02's `list_notes`, and was deleted through Step 03.
- Deployment succeeded with Wrangler 4.170.0. Worker: `learn-mcp-step-03`. Version: `04ce1492-155a-497b-9d75-3c75abd10bb4`.
- The local Worker ran with Wrangler 4.170.0 because the project-pinned Wrangler 4.166.0 runtime could not start compatibility date `2026-11-27` (its bundled runtime supports dates through `2026-11-26`). The configured project date was left unchanged.

## Reflection

I learned how resource URIs, list/read requests, prompts, and resource-change subscriptions fit alongside the existing tools.
The tricky part was testing a long-lived notification stream; I used a second MCP request while the subscription stream stayed open.
Next I will learn how MCP skills can provide reusable procedures across clients.
