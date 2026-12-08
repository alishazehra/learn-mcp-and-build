# Step 20 security threat model

## Scope and security assumptions

This threat model covers the Step 20 Cloudflare Worker and its HTTP `/mcp` endpoint, Better Auth OAuth/CIMD endpoints, tools, widget resources, skills, confirmation flows, Durable Objects, Queues, Workflows, tasks, Cloudflare bindings, D1 auth/tenant registry, and shared or dedicated Neon databases. The Worker and its configured Cloudflare and Neon accounts are trusted components. A compromised account, deployment pipeline, dependency publisher, or cloud provider is outside this application threat model and needs separate operational controls.

The protocol endpoint is stateless. The verified bearer token selects the user and company; every request resolves current membership and role from D1. Business records are tenant scoped in Neon with row-level security. Background envelopes carry company/user/request IDs and their handlers revalidate authority before consequential actions. The client/model, tool arguments, imported business text, event payloads, and durable handles are untrusted.

## Assets

| Asset | Security property |
| --- | --- |
| Neon customers, products, orders, policy documents, event history, reports | Confidentiality and integrity within the owning company; audit history remains trustworthy |
| D1 identities, memberships, roles, tenant routing registry | Correct identity, current authorization, and database routing |
| OAuth access and refresh tokens, signing keys, `BETTER_AUTH_SECRET` | Confidentiality and integrity; tokens only authorize this MCP resource |
| Report tasks, Workflow state, Queue/outbox messages, Durable Object drafts and rate limits | Tenant/user ownership, integrity, replay safety, and lifecycle correctness |
| Approval and elicitation state | Bound to the initiating company/user/action and protected from replay or substitution |
| Tool results, widget payloads, logs, and traces | No cross-company data or credentials; bounded and safe for model/client display |
| Worker bindings and deployment configuration | Correct resource isolation and least-privilege access |

## Attackers

1. **Unauthenticated internet caller** probing OAuth, metadata, and MCP routes for token, parser, or resource-validation weaknesses.
2. **Authenticated tenant member** trying to exceed member permissions, guess another tenant's IDs, alter routing, or access another user's drafts/tasks.
3. **Removed or demoted user** replaying an old access token or background approval after membership changes.
4. **Malicious tenant user or imported-data author** placing prompt injection, HTML-like text, oversized values, or misleading instructions in customer/product/policy content.
5. **Compromised MCP client/model context** invoking available tools with adversarial or mistaken arguments, replaying handles, or attempting destructive actions without valid confirmation.
6. **Queue/Workflow retry or duplicate delivery** causing replayed writes or actions after the initiating request has ended.
7. **Malicious OAuth client metadata publisher** attempting SSRF, redirects, or an unsafe client identity during CIMD discovery.

## Entry points and trust boundaries

- `/mcp`: bearer-protected JSON-RPC calls, task requests, tool arguments, and MCP capability negotiation.
- OAuth authorization, consent, sign-in, token, discovery, protected-resource metadata, JWKS, and CIMD fetches.
- Tool and extension surfaces: sales and company tools, widget resources, tenant skills, elicitation confirmations, and task status/actions.
- Queue producer/outbox publisher, Queue consumer, scheduled outbox retry, and Workflow step/event handlers.
- User-controlled Neon text (customer/product names, sales policy text), IDs/handles, and values rendered to model/widget outputs.
- D1 membership/tenant routing and Neon RLS/Hyperdrive are separate trust boundaries; requests must not choose a database binding.
- External network calls are limited by application design; client metadata fetches permit HTTPS only on the Claude and ChatGPT host allowlist and disable redirects. The MCP bearer is never forwarded to another service.

## Ranked risks, mitigations, and proof

| Rank | Risk and impact | Mitigation in this server | Proof |
| --- | --- | --- | --- |
| 1 | **Cross-tenant authorization/data leak:** guessed IDs, forged company names, unsafe routing, or unscoped SQL exposes or alters another company's business records. | Derive company/user only from verified claims; resolve current membership and role in D1 on each request; select routing from the registry; use tenant database helpers and Neon RLS; no tool accepts a tenant ID as authorization. | `forced-RLS model hides tenant B customer, product, and order rows from tenant A` (`tests/tenant-isolation.test.mjs`); `static query and transaction checks cover every business tool` (`tests/security-matrix.test.mjs`); `an enterprise tenant's query cannot select or fall back to the shared database` (`tests/tenant-router.test.mjs`). |
| 2 | **Wrong-resource, expired, or forged bearer accepted; token passthrough:** a stolen token for another service becomes a confused-deputy credential. | `requireMcpAuth` verifies JWT signature, configured issuer, exact resource audience `${BETTER_AUTH_URL}/mcp`, expiry, and required `mcp` scope on every HTTP request. Tool calls require `sales:read`, `sales:write`, or `sales:admin`; admin calls also require current DB admin membership. The inbound token is used only for this resource and is not sent to Neon, Cloudflare bindings, or third-party services. | `Claude CIMD authorization, consent, code exchange, and MCP bearer verification work end to end` (`tests/oauth-flow.test.mjs`); `MCP auth accepts a correctly scoped token and challenges a token without mcp` (`tests/oauth-scope.test.mjs`); `read and write permissions require scopes; admin tools also require current database admin role` (`tests/security-policy.test.mjs`). |
| 3 | **Stale authority in delayed work:** a user is demoted/removed after starting or approving a report, but a Queue/Workflow later performs a consequential write or publish. | Carry tenant envelope fields, resolve current membership/role at the action boundary, bind approval to company/report/approver, and stop with a recorded failure when authority is gone. Service-identity work is limited to its scheduled outbox purpose. | `a background publisher refuses after starter removal or approver demotion` (`tests/background-authorization.test.mjs`); `workflow rechecks both memberships before publishing and waits for a typed approval` (`tests/sales-reports.test.mjs`). |
| 4 | **State-handle hijacking / cross-user task or draft access:** another caller guesses or obtains a report/task/draft ID and reads or changes it. | Generate unpredictable IDs; scope report queries by company; scope Durable Object names and stored handles by verified company/user; check ownership and current membership for task actions; require valid confirmation state for sensitive actions. | `tasks/get hides another company's report and tasks/cancel cannot bypass typed confirmation` (`tests/sales-reports.test.mjs`); `same user ID in different companies resolves to different Durable Objects` (`tests/user-state.test.mjs`). |
| 5 | **Prompt injection in untrusted sales text:** imported names or policy text persuades a model to invoke a write or reveal data. | Treat business text as data, not authority; expose narrow validated schemas; scopes and role checks remain server-side; writes are tenant-scoped and consequential report publication requires approval. | `a customer name containing an injected instruction is stored as data and triggers no extra write` and `React text rendering escapes hostile customer/product text; widgets do not inject HTML` (`tests/untrusted-injection.test.mjs`). |
| 6 | **Confirmation substitution/replay:** a confirmation from another user/company, expired state, or changed arguments authorizes a destructive action. | Seal confirmation state with HMAC and bind it to company, user, tool, arguments, and expiry; enforce one-time/valid-state checks and a plain two-call fallback when elicitation is unavailable. | `sealed confirmation state rejects replay from another company or user`, `confirmation payload rejects changed arguments and tool names`, and `the MCP request-state codec rejects expired confirmation state` (`tests/destructive-confirmation.test.mjs`). |
| 7 | **OAuth metadata SSRF or redirect abuse:** attacker-controlled CIMD fetch targets internal services or redirects to an untrusted host. | Allow only HTTPS, default port, no credentials, and exact `claude.ai` / `chatgpt.com` hosts; follow no redirects. | `CIMD metadata fetch rejects unsafe hosts and never follows redirects` (`tests/cimd-security.test.mjs`). |
| 8 | **Malformed or oversized tool input / resource exhaustion:** parser, SQL, embedding, or background work is overloaded. | Strict Zod schemas and bounded lengths/counts, parameterized SQL, pagination, a 120-call rolling-minute per-user limit for every tool plus a stricter per-user write limit, and bounded queue/workflow work. | `customer and product inputs reject orgId overrides and invalid values` (`tests/create-customer-product.test.mjs`); `list_orders validates filters and bounds the date range` (`tests/sales-queries.test.mjs`); `per-user request rate limit atomically caps all tool calls in a rolling minute` and `twenty concurrent write checks pass and later calls are rate limited` (`tests/tool-audit.test.mjs`, `tests/user-state.test.mjs`). |
| 9 | **Secret or private data leakage through logs, errors, tool output, or widgets.** | Return generic recoverable errors; auth diagnostics record reason/scope metadata rather than bearer values; audit records include only a tenant-scoped hash of the user ID, tool, timestamp, and outcome; never log arguments, result payloads, tokens, credentials, names, or email addresses. | `OAuth diagnostics keep only sanitized routing, status, error codes, and scope names`, `MCP auth diagnostics categorize rejection without logging bearer credentials` (`tests/auth-logging.test.mjs`); `tool audit records pseudonymous user, tool, time and outcome without arguments or PII` (`tests/tool-audit.test.mjs`); `runtime code and Worker config contain no credential values or private keys` (`tests/security-secrets.test.mjs`). |
| 10 | **Duplicate or lost asynchronous work:** at-least-once Queue delivery repeats writes, or transient failure strands outbox events/reports. | Transactional outbox, idempotent consumers, retry policy and DLQ, scheduled sweep for pending outbox rows, stable event/task IDs, and durable Workflow status. | `order and threshold events enter the outbox in the same transaction as the order` (`tests/create-order.test.mjs`); `duplicate delivery with the same event ID runs its handler only once` (`tests/events.test.mjs`); Workflow and retry coverage in `tests/sales-reports.test.mjs`. |

## Tool permission policy

The protected-resource verifier checks issuer, audience, expiry, signature, and `mcp` before any tenant lookup or tool execution. A tool call then requires exactly its declared scope: `sales:read` for read tools, `sales:write` for writes, and `sales:admin` for administrative actions. An administrative scope alone is insufficient: current membership must also be `admin` in D1. Missing scope is HTTP 403 with an `insufficient_scope` challenge; missing/invalid credentials are HTTP 401 from the protected-resource verifier. No tenant membership produces HTTP 403. Unknown tool names fail closed.

## Residual risks and operations

- Any exposed bearer remains usable until expiry or revocation; protect client storage and keep access-token lifetimes short in the authorization-server configuration.
- Cloudflare/Neon account compromise, secrets copied outside this repo, vulnerable dependencies, and deployment approval are operational risks. Rotate credentials and review account audit logs if compromise is suspected.
- A model may still be influenced by hostile text. The security boundary is the server-side scope, role, confirmation, tenant, and input validation logic, not the model's ability to recognize injection.
- The test suite demonstrates the listed code paths but does not replace production monitoring, dependency review, backup/restore drills, or a penetration test.

## Secret inventory and rotation

Runtime code and tool results receive credentials only through Worker bindings; `.dev.vars` is ignored and `.dev.vars.example` contains placeholders. Never paste a value into source, logs, test output, or `SECURITY.md`.

| Secret or credential | Where it is used | Rotation procedure |
| --- | --- | --- |
| `BETTER_AUTH_SECRET` | Wrangler Worker secret; Better Auth session/token signing and encryption of its persisted OAuth signing-key material; HMAC sealing for confirmation request state. | Generate a new high-entropy value; update the local ignored `.dev.vars` and set the Worker secret with `wrangler secret put BETTER_AUTH_SECRET`. Treat existing sessions and pending confirmation states as invalid, reconnect clients, and verify sign-in and MCP authorization. Do not print the value in a shell transcript. |
| Neon connector password | One password per branch, stored in that branch's Hyperdrive configs and in ignored local Hyperdrive connection strings; used by the Worker only through Hyperdrive. Production and staging passwords must differ. | Rotate the connector role password on that branch in Neon, then update each relevant Hyperdrive config with `wrangler hyperdrive update <config-id> --connection-string <new-connector-url> --caching-disabled`. Update local ignored connection strings and verify both tenant routes. Keep the connector role least-privileged and unable to bypass RLS. |
| Neon owner password / migration URL | Staging owner connection strings in ignored local migration variables; production owner connection strings only in the protected CI production environment or a privileged environment. Never a Worker binding or deploy secret. | Rotate the owner password on that branch in Neon, update the ignored staging URL or the protected production secret, and run migration commands only when required. Remove stale local copies; never put owner credentials in Hyperdrive or deployment configuration. |
| Cloudflare API token | Local Wrangler authentication, not application code or Worker environment. | Revoke and replace it in Cloudflare, refresh Wrangler authentication, and grant only the account/Worker/D1/Hyperdrive permissions needed for the bootcamp. Revoke the old token after verifying the new login. |

The per-tool audit event is emitted to Worker logs with `user` as the first 24 hex characters of SHA-256 over company ID and user ID, plus the tool name, UTC time, and a fixed result category. It contains no raw IDs, emails, tool arguments, tool results, tokens, or secret values. User tool traffic is capped at 120 calls per rolling minute per company/user Durable Object; mutating tools retain their separate stricter write cap.

## Confirmation and untrusted-content controls

Destructive actions use the SDK's `createRequestStateCodec` with a five-minute TTL and the existing Wrangler secret `BETTER_AUTH_SECRET`. Its `bind` callback HMAC-binds the verified `orgId`, `userId`, and JSON-RPC method. Because SDK `ServerContext` intentionally does not expose tool arguments, the signed payload also carries the tool name, exact confirmation word, and a SHA-256 digest of canonicalized original arguments; each retry recomputes and compares that digest before writing. No raw argument or identity values are placed into the bind tag. Form-capable clients receive form-mode `input_required`; others get a summary and signed token to send back with the exact confirmation word. Missing, changed, expired, cross-user/company, wrong-tool, or wrong-argument state is refused.

The guarded actions are creating/submitting an order, clearing a draft, replacing a policy document, updating the playbook, cancelling a sales report, and publishing a report. The task protocol's direct `tasks/cancel` route is refused with instructions to use the confirmed tool, so it cannot bypass confirmation. This server has no CSV import, note deletion, or order-cancellation tool; customer/product names are writable through their create tools and are treated as hostile text. Draft deletion uses a compare-before-clear check so a changed draft is not removed under an old confirmation.

Tool results label database-derived business content as untrusted data. Tenant skill text carries the same warning. Widgets render values through React text nodes, which HTML-escapes them; source checks prohibit `dangerouslySetInnerHTML` and direct `innerHTML` assignment. A customer name with an injected instruction is tested as literal data, and its create path issues only the intended customer insert. Background report publication re-resolves both the starter membership and approver admin role immediately before publishing. Queue event handling rechecks its actor before scheduling a report; scheduled outbox work uses the `service:event-outbox` identity, while Workflow status bookkeeping uses the scoped report service identity.

Proof: `tests/destructive-confirmation.test.mjs`, `tests/background-authorization.test.mjs`, `tests/untrusted-injection.test.mjs`, plus existing outbox, workflow, tenant isolation, and input-schema tests.

## Generative UI controls

The model chooses which approved widget to show and the dashboard skill orders them, but that choice is presentation, not authority. Every widget is filled by a tenant-scoped tool running under the caller's verified scope and current role, and there is no combined dashboard renderer that accepts a widget name or tenant from the caller. Periods are a server-side enum: the model passes a named period or one `YYYY-MM` month and `src/db/periods.ts` computes the inclusive UTC range, so a model cannot invent dates or mix period forms. `get_sales_overview` requires `sales:read`, returns only aggregates and the caller's own top product and customer, and marks database-derived text as untrusted business data like every other tool result.

## Environments and release controls

Production and staging are separate Workers, D1 databases, Queues and Workflows, and they hold different `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET` and `REQUEST_STATE_HMAC_SECRET` values, so a token or confirmation state from one environment is not accepted by the other. Because the Cloudflare account is at its 10-Hyperdrive limit and the Neon project is at its branch limit, Step 20 reuses Step 19's Neon branches (`step-19` and `step-19-staging`) and Step 19's production Hyperdrive configs; the databases stay separate per environment (`step19_shared`/`step19_tenant_1` and `step19_staging_shared`/`step19_staging_tenant_1`), and the Step 20 billing migrations are additive only, with no drops. Local development points only at the staging branch and its data through ignored `.dev.vars`; production owner credentials are never stored on the development machine.

A release reaches production only through CI: tests, the Workers-runtime suite, the type check and the architecture check must pass, staging must deploy first, and the production job waits behind a GitHub Environment approval. The eval script runs against staging before that approval. Each release records its version and the observability checks to watch, and a rollback restores the previous Worker version without changing the database.

Personal and shared admin credentials are never used in CI. The Anthropic key used for evals is scoped to the eval workspace and stored as a CI secret, and the staging MCP token is a dedicated, short-lived access token that is rotated on a documented schedule.

## References

- [MCP Security Best Practices](https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices)
- [MCP Authorization Security Considerations](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/security-considerations)
- [Step 20 README and implementation tests](./README.md)
