# Step 17 architecture boundaries

The server is one Cloudflare Worker. These are the boundaries every change must stay inside. `scripts/check-architecture.sh` enforces the ones a text search can see.

## Modules

- `src/index.ts` - the Worker entry point and MCP composition: tools, widget resources, auth routing, queue and scheduled handlers.
- `src/tenant.ts`, `src/tenant-router.ts`, `src/tenant-storage.ts` - resolve the company once per request and build tenant-scoped names and keys.
- `src/db/` - the only code that touches Postgres, through the tenant transaction helper.
- `src/auth.ts` - Better Auth setup and the company-selection flow.
- `src/widgets/` - React MCP Apps widgets and their resources.
- `src/security.ts` - the tool-to-scope and role matrix.

## Rules

1. Only `src/db/index.ts` imports a database driver (`pg`, `@neondatabase/serverless`), runs `set_config`, or opens and closes a transaction.
2. Tools, resources and widgets never import the database driver, and widgets never import `../db`.
3. Durable Object names are built only by the tenant helpers: `idFromName` appears only in `src/user-state.ts`, around `userStateName(...)`.
4. Company-prefixed storage keys are built only by the tenant helpers in `src/tenant.ts` and `src/user-state-core.ts`.
5. No tool input schema accepts a company or user override: `src/tenant-inputs.ts` has no `orgId`, `org_id`, `userId` or `user_id` (except `switchCompany`'s `org_id_or_name`).

Changing a rule and the code it governs is two changes, never one.
