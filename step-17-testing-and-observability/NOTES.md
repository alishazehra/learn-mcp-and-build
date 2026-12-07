
# Step 17 notes
Live MCP URL= https://learn-mcp-step-17.alishazehra645.workers.dev/mcp

## What was built
- Tests in the Workers runtime (Vitest + Cloudflare's plugin) and the original Node suite: 93 passed, 3 skipped (the Neon integration tests need a configured branch).
- `evals/` with 30 prompts and their expected tool, arguments and widget, plus `scripts/evals.mjs` for the choice-only and read-only MCP runs (skipped without API credits).
- Structured JSON tool-call logs (tool, pseudonymous user, duration, result, error type) and Workers observability for logs and traces.
- `ARCHITECTURE.md` and `scripts/check-architecture.sh`.
- CI: runs on every push.

## Architecture
The server is one Cloudflare Worker. The boundaries, written in `ARCHITECTURE.md` and enforced by `scripts/check-architecture.sh`:
- only `src/db/index.ts` imports the database driver, sets the tenant or opens a transaction;
- tools, resources and widgets never import the database driver, and widgets never import `../db`;
- Durable Object names are built only by `userStateName()`;
- company-prefixed storage keys come only from the tenant helpers;
- no tool input schema accepts a company or user override.

Tenancy, auth, the MCP transport, widgets and the queue/workflow handlers all sit inside those boundaries.

## Architecture check
With a temporary `import { Client } from "pg";` at the top of `src/index.ts`, the check printed:

```text
FAIL: database driver imported outside src/db/
  src/index.ts:1:import { Client } from "pg";
Architecture check FAILED
```

I undid that edit; the check passes again.

Practice: 1 B, 2 C, 3 B, 4 D, 5 A, 6 D, 7 C, 8 A, 9 B, 10 D

## Reflection
What I learned: how to test an MCP server at three levels - the logic itself, the real Workers runtime with its bindings, and the model's tool choice - and why each one catches what the others miss.
What was hard: the confirmation round trip between the server, the client and the widget; I got past it by reproducing it as a no-elicitation client over MCP and fixing each layer with a regression test.
What I will learn next: how to wire these checks into CI and read the traces in the Cloudflare dashboard, so a regression is caught before a client sees it.
