# Release checklist

Run this for every production release. Copy it into `NOTES.md` for the release you are doing and tick each item.

## Before the release

- [ ] `npm test`, `npm run test:workers`, `npm run typecheck` and `bash scripts/check-architecture.sh` pass locally.
- [ ] CI is green on `main`, including the staging tool and widget check.
- [ ] `tests/step-isolation.test.mjs` passes; production and staging still share no resource.
- [ ] The cross-tenant suite (`tests/rls.integration.test.mjs`, `tests/connector-role.test.mjs`, `tests/migration-history.test.mjs`) passes against the staging databases.
- [ ] Staging has been deployed from the same commit and the cross-client test plan passes there in claude.ai, Claude Desktop and ChatGPT.
- [ ] Any migrations are forward-only and the previous production version still works with the new schema for one release.
- [ ] `evals/manual-results.md` records the staging pass, or the automated eval was run with the eval-scoped key.

## Version and changelog

- [ ] Bump the server version in `src/index.ts` and `src/mcp-http.ts` (`1.0.0` → `1.0.1`, and so on).
- [ ] Write one line per user-visible change: new tools, changed arguments, changed result fields, changed widget payloads.
- [ ] Name any breaking change and its transition. Keep the old field for one release and announce it; do not rename silently.
- [ ] Note the D1, Neon, Queue or Workflow changes the release needs.

## Deploy

- [ ] Approve the `production` GitHub Environment. The workflow applies the production Neon migrations, then the D1 migrations, then deploys the Worker. The Neon step reads owner URLs only from that Environment's secrets.
- [ ] Watch the deploy finish and note the deployed version.
- [ ] Confirm the production `/mcp` URL answers and the OAuth metadata resolves.
- [ ] Run the smoke pass from the cross-client test plan in claude.ai or Claude Desktop.

## Gradual rollout

- [ ] Keep the release to staging for the first hour and watch the same signals there.
- [ ] If the platform offers a gradual rollout for your plan, start at a small percentage and widen it only after the error rate stays flat.
- [ ] Reconnect one client per host first; if it fails, roll back before asking everyone to reconnect.

## What to watch for the first hour

- [ ] Error rate and 401/403 mix in Workers metrics.
- [ ] `tools/list` latency and tool-call duration, compared with the previous release.
- [ ] Queue backlog, DLQ depth and Workflow failures.
- [ ] Structured logs for repeated `insufficient_scope`, tenant-missing or confirmation-refused outcomes.
- [ ] Any client-specific report from the manual pass.

## Rollback

- [ ] If the error rate or a critical tool breaks: `wrangler rollback --name learn-mcp-step-21`.
- [ ] Confirm the previous version answers and the smoke pass passes.
- [ ] Write what broke, the version you rolled back to, and the follow-up fix in `NOTES.md`.
- [ ] Do not roll back a migration by hand; ship a corrective migration forward.

## After the release

- [ ] Record the release version, date, approver and result in `NOTES.md`.
- [ ] Update `evals/manual-results.md` with the production pass.
- [ ] Close the release only when logs and metrics look normal for an hour and both primary clients have been checked.
