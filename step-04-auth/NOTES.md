# Step 04: OAuth, Companies, and Roles

Live MCP URL: https://learn-mcp-step-04.step-01-hello-world.workers.dev/mcp

## What I built

This step protects the Step 03 notes server with Better Auth and D1. Users sign in with email and password, then authorize a company for their MCP connection. Better Auth provides the MCP OAuth server, JWT signing keys, CIMD support, authorization metadata, and a D1-backed user/session store. Dynamic Client Registration remains enabled as a compatibility fallback.

New users receive a personal company with an admin membership. The sign-in flow presents the user's available companies, and the selected company ID is carried in the verified access token's `reference_id` claim. Every MCP request checks that the user still belongs to that company and reads the current role from D1. No tool accepts a user or company ID as input.

Notes stay in Workers KV. Each key is scoped as `org:<orgId>:user:<userId>:note:<noteId>`, so users in one company still have separate notes. The four notes tools remain available. Resources use `note://{id}`, and `summarize_notes` is the only prompt. `list_company_members` is admin-only and returns a clear 403-style tool error for members.

Tools: `list_notes`, `get_note`, `create_note`, `delete_note`, and `list_company_members`. Resource: `note://{id}`. Prompt: `summarize_notes` with an optional tag.

## How it works

- `src/auth.ts` configures `@better-auth/mcp`, `@better-auth/cimd` with the `mcp-2026-07-28` profile, the JWT plugin with its separate `/token` path disabled, and the organization plugin.
- `src/index.ts` requires a valid MCP bearer token before handling `/mcp`. Missing authorization returns 401 and OAuth protected-resource discovery metadata. The MCP server is built through stateless `createMcpHandler` with legacy protocol handling rejected.
- `src/tenant-data.ts` resolves `sub` and `reference_id` from verified claims, checks current membership and role on every request, and scopes KV operations to that user and organization.
- `src/cimd-transport.ts` allows metadata fetches only from the Claude and ChatGPT HTTPS hosts, refuses 301/302/303/307/308 redirects, and accepts 304 for cache revalidation.
- `wrangler.jsonc` binds the Step 04-only KV namespace and the auth-only D1 database. `.dev.vars.example` contains placeholders; do not copy real credentials into tracked files.

Single sign-on is optional in the official step and was not added because no test identity provider was configured. Enterprise-Managed Authorization is also not implemented; it is a distinct flow where a company identity provider authorizes a connector for its employees, rather than each person signing in through SSO.

### Enterprise-Managed Authorization and ID-JAG

Ordinary OAuth in this step has each user sign in, choose a company, and consent to this MCP client. SSO can change how the user proves their identity, but the MCP authorization server still issues its own token through the per-client OAuth flow. Enterprise-Managed Authorization (EMA) instead lets an enterprise IdP centrally authorize access. The client obtains an Identity Assertion JWT Authorization Grant (ID-JAG) from that IdP and presents it to the MCP authorization server using the JWT bearer grant; the server then issues its own resource-bound MCP access token.

An EMA-capable authorization server must validate the ID-JAG signature against trusted IdP keys and check its issuer, audience, expiry and other required claims, including client and resource binding. It must map the trusted subject (and verified email when needed) to a D1 user and company, apply current membership and policy checks, and issue its own MCP token with the correct audience, company reference and scopes. It also needs suitable replay, audit and revocation handling.

As checked on 2026-12-03, this project pins Better Auth 1.7.29. Its MCP/OAuth provider supports the ordinary authorization-code flow tested below, but the installed provider does not implement the ID-JAG JWT bearer grant or the preceding RFC 8693 token exchange. Better Auth's upstream [ID-JAG/EMA support request](https://github.com/better-auth/better-auth/issues/10338) is still open. This project does not accept or exchange ID-JAGs; adding it would require dedicated provider support or a carefully reviewed custom OAuth extension. See the [MCP Enterprise-Managed Authorization specification](https://modelcontextprotocol.io/extensions/auth/enterprise-managed-authorization) and [Better Auth MCP documentation](https://better-auth.com/docs/plugins/mcp).

## Tests and checks actually run

- `npm run typecheck` — passed.
- `npm test` — passed: 11 tests across 2 files. Coverage includes selected-organization token claim mapping, same-company user isolation, membership and current-role lookup, member denial before the admin query, rejection of all five required redirect statuses, acceptance of 304, and rejection of an untrusted CIMD origin.
- `npm run db:migrate:local` — passed; Wrangler applied all 3 D1 migrations locally.
- Local Worker with Wrangler 4.170.0 — `/sign-in` and `/select-company` returned 200; OAuth authorization-server metadata returned 200; `POST /mcp` returned 401 with a protected-resource metadata challenge both without a token and with an invalid bearer token.
- Local sign-up — returned 200; the new user's session listed one company. Local D1 inspection confirmed personal organizations and admin memberships were created.
- Full local OAuth authorization-code flow — passed using DCR, PKCE S256, sign-up, company selection, consent, callback, and token exchange. The issued JWT included `sub`, `aud`, and the selected `reference_id`; `requireMcpAuth` accepted it and the membership check resolved the selected company. This test found and led to the fix for the missing claim.
- Authenticated MCP requests — passed for all five listed tools. As an admin, `create_note`, `list_notes`, `get_note`, `delete_note`, and `list_company_members` worked. `resources/list` and `resources/read` returned the created note; `prompts/list` returned only `summarize_notes`, and `prompts/get` worked with and without a tag.
- Member authorization and tenant isolation — passed. After changing a second local test user's membership to `member`, its already-issued token was denied by `list_company_members`. A separate organization's token could not read the first user's note and its `list_notes` result was empty. The temporary note was deleted.
- `npm run deploy -- --dry-run` — passed; Wrangler bundled the Worker and exited in dry-run mode.

The Wrangler dependency is pinned to 4.170.0, which supports the configured `2026-11-27` compatibility date. The OAuth client used for the end-to-end test was a local verification client, not MCP Inspector, Claude, or ChatGPT. Temporary notes, test users, and local OAuth clients were removed after verification. No deployment or hosted-client test was performed.

## Reflection

I learned how the selected company must be explicitly added to a Better Auth 1.7 access token before the Worker can resolve its tenant.
The hardest issue was tracing a successful token exchange to a missing `reference_id` claim; the authenticated MCP test exposed it and verified the fix.

What surprised me was that a token can look perfect - it exchanges, it verifies, it has `sub` and `aud` - and still be useless because it does not say *which* company it is for. That taught me to never trust a token just because it is valid; I have to check what claims it actually carries.

What I will do differently next time: I will log the decoded claims (without secrets) early in a test, instead of guessing why the tenant check is failing.

### What I will learn next

Next I will verify the deployed OAuth flow in MCP Inspector and then test sign-in in Claude and ChatGPT. After that, I want to learn how Enterprise-Managed Authorization works in practice - how an enterprise IdP issues an ID-JAG and how the MCP server validates it - so I understand the difference between a user signing in themselves and a company authorizing a connector for all its staff.
