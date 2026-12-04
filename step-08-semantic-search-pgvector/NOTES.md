https://learn-mcp-step-08.step-01-hello-world.workers.dev/mcp

## Live URL and deployment check

The deployed `/mcp` endpoint returns **401 Unauthorized** without authentication.

## Architecture

- `policy_documents` and `policy_passages` use pgvector. Each numbered rule is stored as one passage with its document and line for citations.
- `search_sales_policy` embeds queries with BGE-M3 and returns tenant-scoped passages with citations.
- Shared org `3B84VAxPB1keX5A1LTI6c1ohgAq7EAH8` routes through D1 to `SHARED_DB`; Acme Enterprise org `org_enterprise_acme` routes to `ENTERPRISE_DB`.
- Forced row-level security and `org_id`-scoped queries protect passages across companies; the repository includes cross-tenant checks.
- `scripts/embed.mjs` splits three numbered rules per company and embeds them with BGE-M3. `EMBEDDING_MODE=test` selects the deterministic test embedder.
- `add_policy_document` and the embed script replace the existing document and passages inside a tenant transaction. The current schema creates a replacement document row; it has no separate version counter.

## Measuring retrieval

At threshold **0.55**, `npm run eval:retrieval` reports **10/10** expected hits in the top three and **2/2** correct abstentions: **PASS**. This cutoff passes the current question set while abstaining on its off-topic questions.

## Verified ChatGPT tests and screenshots

- "Can I give 15% discount to a new customer?" — Correct: manager approval is required. Cited *Stockroom Shared Sales Policies*, line 1; line 3 says new customers prepay their first two orders. Screenshot to add: `chatgpt.png`.
- "Do we offer lifetime warranty?" — Correct abstention: the policies do not cover it. Screenshot to add: `chatgpt-2.png`.
- Still to capture in Claude: the same two prompts, saved as `claude.png` and `claude-2.png`.

## How to reproduce

From this step folder, run `npm run embed` and `npm run eval:retrieval`. Deploy with `npm run deploy`, then try the two prompts in ChatGPT and Claude.

## Files changed

- `src/tenant.ts`
- `scripts/embed.mjs`
- `scripts/eval-retrieval.mjs`
- `evals/retrieval.json`
- `package.json`
- `NOTES.md`

## Reflection

- **What I learned:** Semantic search combines embeddings, pgvector and retrieval-augmented generation (RAG) to find rules and cite their sources.
- **What was hard:** D1 initially had only the shared org. I registered and routed the enterprise org, fixed the D1 column-name lookup in `src/tenant.ts`, and redeployed.
- **What I will learn next:** Embeddings, pgvector and RAG.
