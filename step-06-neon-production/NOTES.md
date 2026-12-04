Live MCP URL: https://learn-mcp-step-06.step-01-hello-world.workers.dev/mcp
Local Step 06 development MCP endpoint (while `npm run dev:hyperdrive` is running): http://127.0.0.1:8787/mcp

## Final technical verification ? 2026-12-04

| Requirement | Status | Evidence |
| --- | --- | --- |
| Development Hyperdrive | PASS | Cloudflare lists `learn-mcp-step-06-dev` (`8be3375a086c4304af780de304808d19`) on the development endpoint with `stockroom_connector` and caching disabled. Wrangler's `development` environment binds it. |
| Development/production D1 separation | PASS | Wrangler default uses `learn-mcp-step-06-auth`; `development` uses `learn-mcp-step-06-development-auth`. Remote listing confirms distinct IDs; all three development D1 migrations are applied. |
| Production Hyperdrive | FAIL / NOT CONFIGURED | Cloudflare lists only the development Hyperdrive config; root Wrangler config has no production Hyperdrive binding. No production Neon endpoint or connector credential was verified. |
| Production Hyperdrive prerequisites | NOT VERIFIED | Need the production Step 06 Neon branch name/ID and endpoint host/database; a production-branch migration-owner credential for reviewed migrations; a production `stockroom_connector` password/role with NOBYPASSRLS and DML-only grants; then a new Cloudflare Hyperdrive config ID with caching disabled and a root binding. Cloudflare Wrangler access is available. The default Worker secret-name listing contains `DATABASE_URL` and does not list `BETTER_AUTH_SECRET`; secret values were not read. Later, remove the obsolete production `DATABASE_URL`, set the required auth secret, and deploy only when authorized. |
| Canonical Neon development branch identity | PASS | Manually verified in Neon Console: branch `step-06-dev`, branch ID `br-falling-pine-be7oeidb`, endpoint ID `ep-little-river-behqorm9`; the local connection string matches this endpoint. |
| Connector role | PASS | Real development checks and tests confirm `stockroom_connector` has NOBYPASSRLS, intended business-table DML, no schema creation, no TRUNCATE, and cannot execute public SECURITY DEFINER functions or read public views/materialized views. |
| Migration-owner privileges | FAIL (TRUNCATE) | The development login `neondb_owner` owns customers, products, orders and order_items and can TRUNCATE them. PostgreSQL does not allow revoking an owner's inherent TRUNCATE privilege. A NOLOGIN owner without membership cannot be used for ALTER TABLE; granting membership restores migration ability and TRUNCATE. |
| RLS and tenant context | PASS | Real integration tests verify ENABLE/FORCE and fail-closed USING/WITH CHECK policies on all four business tables, cross-tenant read/write denial, unset context, and transaction-local context cleanup on reused connections. |
| Business tools and tenant isolation | PASS | Integration/security tests cover all Neon-backed tools and both tenants: customer/product lists, filtered cursor-paged orders, monthly/product/customer summaries, create_order, get_order and schema inspection. D1 membership listing is checked against the authenticated organization. |
| Transactions, filters and summaries | PASS | Tests cover strict create_order validation, cross-tenant references, DB-sourced prices, rollback on insert failure, list filters/cursors and all summary groupings. |
| Security test matrix | PASS | Tests catch a planted WITH CHECK TRUE policy, a query outside withTenant, and a missing org_id predicate through a separate query-level check. The policy mutation is rolled back; no vulnerable policy remains. |
| Logs, errors, not-found behavior | PASS | Source checks prohibit console logging; integration assertions verify identical tenant-scoped missing-record responses. |
| Migration history, seed and secrets | PASS | Development Neon history/hash checks pass. Seed source is dev-host-guarded and preserves historical prices. Local secret files are ignored/untracked; example values are placeholders. No secret values were printed. |
| Remote development Worker | PASS | The Step 06 development Worker was deployed earlier to `https://learn-mcp-step-06-development.step-01-hello-world.workers.dev`; it is separate from production. |
| Authenticated Claude/ChatGPT client tests | NOT VERIFIED | No authenticated client tool calls were available in this session. |

## Migration-owner conflict and rejected design

The README requires both an owner role that runs migrations and no TRUNCATE right for either role. With direct SQL migrations, the migration login must own the tables, be a member of the owner role, or have equivalent elevated authority. Table ownership inherently includes TRUNCATE; membership/SET ROLE makes that authority available too. Without SECURITY DEFINER, a separate migration login that lacks owner membership cannot ALTER owned tables. The README summary also explicitly says ?no SECURITY DEFINER functions?; its detailed prompt only says the connector must not reach one. These requirements conflict. No compliant direct-migration role arrangement was found without SECURITY DEFINER. The restricted SECURITY DEFINER probe was rejected and not installed.

A development-only transaction probe applied one synthetic allowlisted ALTER through a restricted SECURITY DEFINER function; the migration login and connector lacked TRUNCATE, the connector could not execute the function, and unknown input was rejected. It did not cover the repository's complete migration history, conflicts with the README summary prohibition, and all changes rolled back. Follow-up inspection found no probe roles, schema, or columns. The development database is unchanged. Resolve the README conflict before changing ownership or migration execution.

## ChatGPT MCP, test suite, and production readiness ? 2026-12-04

| Check | Status | Evidence |
| --- | --- | --- |
| ChatGPT authenticated MCP initialize/tools/list | NOT VERIFIED | This Codex session exposes no connected Step 06 tools. Development D1 has zero OAuth access tokens, so no authenticated request could be made without an unavailable login/token. Public protected-resource and authorization-server metadata return 200; unauthenticated POST initialize returns 401 with the expected Bearer challenge. |
| Intermittent empty ChatGPT tool list diagnosis | NOT VERIFIED (likely client snapshot) | Source registers eight tools and public OAuth metadata points to the correct dev resource. OpenAI's [ChatGPT MCP connection guidance](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) says an app can retain a previously approved tool snapshot and workspace admins can refresh it. This is a plausible cause, not confirmed without an authenticated ChatGPT connection and app refresh. |
| Seeded-data end-to-end read-only calls via ChatGPT | NOT VERIFIED | No ChatGPT MCP calls were available. Expected development reference values are retained in the preceding seeded-data verification table; those came from read-only SQL and are not represented as MCP evidence. |
| Two-tenant live RLS matrix | PASS | `npm test` ran the real dev Neon integration test for customers, products, orders and order_items, both tenant contexts, cross-tenant read/write denial, no-context fail-closed behavior, pooled-context cleanup, and tenant tool query paths. Follow-up read-only check found zero leftover `rls_test_%` rows in all four tables. |
| Planted bug 1: WITH CHECK TRUE | PASS | Integration test changes the policy inside a transaction, detects the bad predicate, rolls back, and verifies the secure policy is restored. |
| Planted bug 2: query outside withTenant | PASS | Security-matrix mutation test detects a business tool moved outside `inCompany/withTenant`. |
| Planted bug 3: missing org_id predicate | PASS | Separate query-level mutation check rejects the missing predicate, which RLS alone would mask. |
| create_order automated success/validation/price/rollback checks | PASS | Existing tests verify tenant-scoped creation, invalid and cross-tenant references, database-sourced prices, and transaction rollback through a fake client. The live tenant matrix checks cross-tenant create_order rejection. No live order was created by these tests. |
| Development migration-owner TRUNCATE | FAIL | Read-only dev catalog check confirms `neondb_owner` owns all four business tables and has TRUNCATE; connector has NOBYPASSRLS and cannot TRUNCATE. PostgreSQL table-owner privileges cannot be selectively revoked. As written, direct migrations without SECURITY DEFINER cannot both ALTER owner-owned tables and deny the migration login owner membership. The README also literally says no SECURITY DEFINER functions. No compliant fix exists without resolving that README conflict. |
| Production configuration | FAIL / NOT READY | Cloudflare lists only the development Hyperdrive; root Wrangler config has no production Hyperdrive binding. Default Worker secret names include `DATABASE_URL` and omit `BETTER_AUTH_SECRET` (values were not read). The production Step 06 Neon branch/endpoint and production connector credential were not verified. No production resources were changed. |

## Remaining manual actions

1. In ChatGPT, reconnect or refresh the existing custom MCP app's tool list, complete its OAuth sign-in, then run authenticated `tools/list` and the seeded-data read-only calls. Compare their outputs to the SQL reference values above. ChatGPT MCP evidence remains pending.
2. Reconcile the migration-owner / no-TRUNCATE / no-SECURITY-DEFINER conflict in the official README before changing the role design.
3. Before any authorized production work, verify the production Neon branch and endpoint, provision its connector credential, configure a separate production Hyperdrive with caching disabled, bind it only in the root Worker environment, and resolve the production Worker secret names.

## Production blocker reassessment — 2026-12-04

| Item | Status | Evidence |
| --- | --- | --- |
| PostgreSQL migration owner can migrate without TRUNCATE | FAIL / requirement conflict | Verified the isolated `step-06-dev` endpoint reports PostgreSQL 18.7. Official PostgreSQL 18 docs state that `ALTER TABLE` requires table ownership, and owner rights cannot be revoked. PostgreSQL 19 retains the same rule and does not define a grantable table `ALTER` privilege. The verified migration login owns all four business tables, so its inherent ownership rights include TRUNCATE. A NOLOGIN owner plus executor membership (or `SET ROLE`) still exposes owner rights to the executor. Without SECURITY DEFINER or changing the README requirement, no direct SQL migration role can both alter these tables and lack effective TRUNCATE. Development catalog probes already confirmed the outcomes; this turn made no database changes. References: [PostgreSQL 18 privileges](https://www.postgresql.org/docs/18/ddl-priv.html), [PostgreSQL 18 ALTER TABLE](https://www.postgresql.org/docs/18/sql-altertable.html), [PostgreSQL 19 privileges](https://www.postgresql.org/docs/19/ddl-priv.html), [PostgreSQL 19 ALTER TABLE](https://www.postgresql.org/docs/19/sql-altertable.html). |
| Production Hyperdrive | FAIL / NOT CONFIGURED | `wrangler hyperdrive list` returns only `learn-mcp-step-06-dev` (`8be3375a086c4304af780de304808d19`) for the development Neon host; caching is disabled. `wrangler.jsonc` binds that ID only under `env.development`; there is no root/production Hyperdrive binding. No production Hyperdrive was created. |
| Production Neon branch and connector credentials | NOT VERIFIED | No production branch ID/endpoint host/database or production connector credential is available in the local Step 06 configuration. Wrangler's `DATABASE_URL` secret is listed by name only and was not read or used to identify/connect to a production database. Needed before an authorized config change: confirm the canonical Step 06 production branch and endpoint in Neon Console; establish the intended production connector role/password and least-privilege grants; then create a separate Hyperdrive with cache disabled. |
| Production vs development auth D1 | PASS / isolated | Root config binds `learn-mcp-step-06-auth` ID `f6401f71-ea5c-490e-ad78-cc8c286a839d`; development binds `learn-mcp-step-06-development-auth` ID `4b3a8d05-ced0-4a83-879d-3fd880c6d232`. `wrangler d1 list` confirms these are distinct resources. |
| Production Worker secret names | FAIL / incomplete | Root/default `wrangler secret list` reports `DATABASE_URL` and does not report `BETTER_AUTH_SECRET`. Values were never accessed. The auth config requires `BETTER_AUTH_SECRET`; `DATABASE_URL` appears to be a legacy binding for application access after the Hyperdrive migration and must be reconciled by an authorized operator, not removed in this audit. |
| Production changes | PASS / none | This audit made no production API, database, secret, Worker, or Hyperdrive changes and did not deploy. |

**Clarification needed from Panaversity:** should the migration login be exempt from the no-TRUNCATE rule (while the connector remains prohibited), or may a tightly scoped SECURITY DEFINER migration mechanism be used despite the README summary's explicit prohibition? If neither is allowed, migrations must be executed by a separate trusted operator outside the constrained migration login, and the README must clarify what “owner role that runs migrations” means. No role redesign is compliant until this is resolved.
## Final production readiness recheck — 2026-12-04

| Requirement | Status | Current evidence |
| --- | --- | --- |
| Migration login with effective migration rights and no TRUNCATE | FAIL / unsatisfiable under current README | Dev Neon is PostgreSQL 18.7. PostgreSQL says `ALTER TABLE` requires ownership and owner authority cannot be revoked; role membership exposes that authority too. PostgreSQL 18 `GRANT` has no grantable table ALTER privilege. No SECURITY DEFINER function or database change was introduced. Sources: [privileges](https://www.postgresql.org/docs/18/ddl-priv.html), [ALTER TABLE](https://www.postgresql.org/docs/18/sql-altertable.html), [GRANT](https://www.postgresql.org/docs/18/sql-grant.html). |
| Production Neon branch/endpoint identity | NOT VERIFIED | No production Step 06 branch ID, endpoint host/database, or connection resource is present in local configuration. Existing local database URL is development-only and endpoint-guarded. |
| Production migration owner and connector roles | NOT VERIFIED | Production database was not connected to. Existing Wrangler `DATABASE_URL` secret is not readable and cannot establish its target, role, or privileges. Do not infer production role status from development verification. |
| Production Hyperdrive | FAIL / NOT CONFIGURED | Fresh `wrangler hyperdrive list` returned only `learn-mcp-step-06-dev` (development host, caching disabled). The only Hyperdrive binding in `wrangler.jsonc` is `env.development`; no production binding/config exists. |
| Production D1 isolation | PASS | Fresh remote D1 listing and config show production/default `learn-mcp-step-06-auth` ID `f6401f71-ea5c-490e-ad78-cc8c286a839d` and development `learn-mcp-step-06-development-auth` ID `4b3a8d05-ced0-4a83-879d-3fd880c6d232`; IDs differ. |
| Production secrets | FAIL / incomplete | `wrangler secret list` (names only) returns `DATABASE_URL`; `BETTER_AUTH_SECRET` is absent. No value was retrieved, printed or changed. Secret upload was not attempted because it would modify production configuration and may publish a Worker version. |
| Overall production readiness | FAIL | Production is not ready: missing production Hyperdrive/binding, unverified Neon branch and role credentials, missing auth secret, and unresolved migration-owner/README conflict. No production resource, secret, data or Worker was modified; no deploy occurred. |

**Required next actions:** Panaversity must resolve the migration-owner/no-TRUNCATE conflict (or amend the README constraints). An authorized operator must then provide/verify the canonical production branch and endpoint, establish least-privilege production owner/connector roles and credential, configure production Hyperdrive with caching off and root binding, and provision `BETTER_AUTH_SECRET` without deploying until separately authorized. Keep the Worker on Hyperdrive rather than `DATABASE_URL`.
## Read-only migration-owner investigation — 2026-12-04

**Result: BLOCKED; no fully compliant migration-login design exists under the current README.** The README requires an owner role that runs migrations and separately says neither role may have TRUNCATE rights, disallows SECURITY DEFINER functions, and requires the connector to remain least-privileged. The required Step 06 migration `0002_tenant_row_security.sql` contains `ALTER TABLE` statements to ENABLE/FORCE RLS on the four business tables and creates policies. PostgreSQL 18 requires table ownership to run `ALTER TABLE`; ownership authority is not grantable/revocable as an ACL permission. PostgreSQL 18 GRANT does not define a grantable table ALTER privilege. Thus, a migration login must own the tables or act as a member of the NOLOGIN owning role. In either case it has effective owner authority; `REVOKE TRUNCATE` cannot remove that authority, and membership/`SET ROLE` exposes it. The NOLOGIN-owner/restricted-executor design therefore does not satisfy the no-effective-TRUNCATE requirement. No exception based on the connector's NOBYPASSRLS/RLS policy resolves this DDL privilege conflict. No SQL, role, policy, database, or production resource was changed in this investigation.

Evidence: the development endpoint was previously verified as PostgreSQL 18.7; its catalog inspection found `neondb_owner` owns `customers`, `products`, `orders`, and `order_items`, and `has_table_privilege(..., 'TRUNCATE')` is true for that owner while false for `stockroom_connector`. Official PostgreSQL 18 documentation: [ownership rights cannot be granted or revoked](https://www.postgresql.org/docs/18/ddl-priv.html), [`ALTER TABLE` requires ownership](https://www.postgresql.org/docs/18/sql-altertable.html), and [ALTER definitions are inherent in ownership, not a grantable privilege](https://www.postgresql.org/docs/18/sql-grant.html).

**Clarification required from Panaversity:** either permit TRUNCATE authority for the migration owner while keeping it forbidden for the connector, permit a narrowly scoped SECURITY DEFINER migration mechanism despite the README's prohibition, or define a trusted external migration operator and revise “owner role runs migrations.” Until that requirement is clarified, keep the existing development schema/roles and do not claim this requirement passes.
## Assignment exception and production configuration recheck — 2026-12-04

| Requirement | Status | Evidence |
| --- | --- | --- |
| Migration-owner TRUNCATE restriction | PASS WITH DOCUMENTED ASSIGNMENT DEVIATION | The user explicitly approved treating the migration-owner no-TRUNCATE restriction as an exception for this assignment. Development catalog evidence remains: `neondb_owner` owns the four business tables and can TRUNCATE. This exception applies only to the migration owner. Runtime `stockroom_connector` remains NOBYPASSRLS, non-owner, without TRUNCATE or schema modification rights, as confirmed by the existing real database role test. The prior technical conflict is retained above as history; do not treat it as permission to weaken connector security. Production owner status remains NOT VERIFIED. |
| Production Neon branch and roles | NOT VERIFIED / BLOCKED | Local credential inventory exposes no Neon CLI/API credential names; `.dev.vars` is development-only. Wrangler's `DATABASE_URL` value cannot be read and does not prove its Neon target or database role. No production branch ID, endpoint host/database, migration-owner login, or connector credential can be verified. No Neon branch or roles were created or modified. |
| Production Hyperdrive | FAIL / NOT CONFIGURED | Fresh `wrangler hyperdrive list` shows only the development config `learn-mcp-step-06-dev` (`8be3375a086c4304af780de304808d19`), with caching disabled. Wrangler binds it only in `env.development`; production connection details are unavailable. |
| Production D1 isolation and migration status | PASS | The production/default `learn-mcp-step-06-auth` ID (`f6401f71-ea5c-490e-ad78-cc8c286a839d`) differs from development `learn-mcp-step-06-development-auth` (`4b3a8d05-ced0-4a83-879d-3fd880c6d232`). Read-only `wrangler d1 migrations list learn-mcp-step-06-auth --remote` reported “No migrations to apply.” |
| Production `BETTER_AUTH_SECRET` | FAIL / NOT CONFIGURED | Root Worker secret names list `DATABASE_URL` and not `BETTER_AUTH_SECRET`; `wrangler versions secret list --name learn-mcp-step-06` confirms the currently deployed 100% version contains only `DATABASE_URL`. Secret values were not read. A request to stage a newly generated secret as an unpublished Worker version via `wrangler versions secret bulk` was rejected by the command safety review before execution; no secret was generated or written. Direct `wrangler secret put` deploys immediately per [Cloudflare docs](https://developers.cloudflare.com/workers/configuration/secrets/), so it was not used. |
| Production data/resources/deployment | PASS / UNTOUCHED | No production Neon API/database operation, Hyperdrive creation, D1 mutation, secret write, or deployment was performed. |
| Overall production readiness | FAIL / NOT VERIFIED | Production Neon target and roles, production Hyperdrive, and required `BETTER_AUTH_SECRET` remain unverified/unconfigured. |

**Exact prerequisites to continue:** provide Neon Console/API access or the verified production project and branch/endpoint identity plus a production migration-owner credential and connector password setup. Cloudflare configuration must then bind a distinct production Hyperdrive with caching disabled. `BETTER_AUTH_SECRET` must be staged through an allowed non-deploying secret-version workflow; the prior attempted command was safety-review blocked. Production migrations can be applied only after the target endpoint is independently verified. D1 isolation and remote migration status are already verified above.
## Production configuration comparison and safe verification — 2026-12-04

| Check | Result | Evidence |
| --- | --- | --- |
| Local database credentials | Development only | `.dev.vars` has names `DATABASE_URL` and `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE`; safe URL parsing printed only their hostnames, both `ep-little-river-behqorm9.c-9.us-east-2.aws.neon.tech`. It also contains `BETTER_AUTH_SECRET`, whose value was withheld. `.dev.vars` is git-ignored and not tracked. No local production connection URL or Neon credential was found. |
| Development Neon identity | PASS | Previously manually verified in Neon Console: branch `step-06-dev`, branch ID `br-falling-pine-be7oeidb`, endpoint ID `ep-little-river-behqorm9`; both local URL hostnames identify that endpoint. |
| Production branch and endpoint identity | PASS (user verified) | User verified in Neon Console: branch `step-06`, ID `br-cold-feather-be6cralc`; endpoint ID `ep-frosty-paper-be3z0r75`; database `neondb`. No connection string is stored here. The host needed for Hyperdrive must be selected as the direct/non-pooled host in Neon. Production role grants remain NOT VERIFIED. |
| Production migration-owner and connector roles | NOT VERIFIED | The remote Worker has a secret named `DATABASE_URL`, but Wrangler does not reveal its value; it is not a local production credential. No production SQL catalog query was run. Do not infer production privileges from development. |
| Hyperdrive | FAIL / production missing | Cloudflare lists only the development Hyperdrive `learn-mcp-step-06-dev` (`8be3375a086c4304af780de304808d19`), caching disabled, and Wrangler binds it only in `env.development`. Root/default production has no Hyperdrive binding. |
| Auth D1 | PASS / isolated | Production/default `learn-mcp-step-06-auth` (`f6401f71-ea5c-490e-ad78-cc8c286a839d`) and development `learn-mcp-step-06-development-auth` (`4b3a8d05-ced0-4a83-879d-3fd880c6d232`) use distinct IDs. Production remote D1 migration listing reports no pending migrations. |
| Production secret names | FAIL / missing required secret | The currently deployed production Worker version lists only `DATABASE_URL`; `BETTER_AUTH_SECRET` is absent. Secret values were not accessed. No secret/resource/deployment changes were made in this check. |

### Safe verification procedure once production access is supplied

1. In Neon Console, open the existing Step 06 Neon project, find the already-existing production branch, and record its **branch ID**. Open that branch's compute endpoint and record the **endpoint ID**, hostname and database name. Compare the endpoint ID/hostname to the `HYPERDRIVE` origin later; do not copy a connection string into chat, notes, shell history, or logs. A hostname can reveal the endpoint ID prefix but does not prove the branch ID; verify both in Console.
2. Obtain the production migration-owner connection credential through an approved secret manager/secure prompt. Run a read-only catalog audit with output limited to role attributes, ownership, grants, RLS flags and policies. Never echo `DATABASE_URL`, print `process.env`, enable SQL/client debug logging, or use shell tracing. The queries to run are:

```sql
BEGIN READ ONLY;
SELECT rolname, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole,
       rolinherit, rolbypassrls
FROM pg_roles
WHERE rolname IN (current_user, 'stockroom_connector');

SELECT c.relname, pg_get_userbyid(c.relowner) AS table_owner,
       c.relrowsecurity, c.relforcerowsecurity,
       has_table_privilege('stockroom_connector', c.oid, 'SELECT') AS can_select,
       has_table_privilege('stockroom_connector', c.oid, 'INSERT') AS can_insert,
       has_table_privilege('stockroom_connector', c.oid, 'UPDATE') AS can_update,
       has_table_privilege('stockroom_connector', c.oid, 'DELETE') AS can_delete,
       has_table_privilege('stockroom_connector', c.oid, 'TRUNCATE') AS can_truncate,
       has_schema_privilege('stockroom_connector', 'public', 'CREATE') AS can_create_schema_objects,
       pg_has_role('stockroom_connector', current_user, 'MEMBER') AS connector_is_member_of_audited_owner
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN ('customers','products','orders','order_items')
ORDER BY c.relname;

SELECT tablename, policyname, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('customers','products','orders','order_items')
ORDER BY tablename, policyname;
COMMIT;
```

The migration-owner TRUNCATE result is covered by the user-approved assignment deviation recorded above. Require `stockroom_connector.rolbypassrls = false`, no connector ownership or membership in the owner role, `can_truncate = false`, `can_create_schema_objects = false`, intended DML grants only, and ENABLE/FORCE tenant policies with matching `USING`/`WITH CHECK` predicates.

3. Compare the role and endpoint evidence with Cloudflare's `wrangler hyperdrive list` output. Production must have its own Hyperdrive config pointing at the verified production endpoint, with query caching disabled, and a root `HYPERDRIVE` binding. Current output contains only the development config.
4. Production credentials are **not available locally**. `.dev.vars` is development-only; Wrangler lists the production Worker's `DATABASE_URL` secret name but cannot reveal its value. Ask the operator to obtain the owner credential and connector password via the approved secret manager, or rotate them through Neon Console into that manager. Do not paste either value into the repository or conversation.
## Production identity and role-audit preparation — 2026-12-04

The user verified the existing production branch in Neon Console: branch `step-06`, ID `br-cold-feather-be6cralc`. The credential-bearing URI they supplied was not copied into this file or used by a tool. Its non-secret components are endpoint ID `ep-frosty-paper-be3z0r75`, pooled hostname `ep-frosty-paper-be3z0r75-pooler.c-9.us-east-2.aws.neon.tech`, database `neondb`; the URI names `neondb_owner` as its login, which is only a candidate identity until the SQL audit confirms `current_user` and role attributes. The message's `Hostname` field was blank and its `Database` field contained a URI; the values above are the parsed host/database. The supplied URI included a password: treat that password as exposed and rotate it in Neon before using it for a live connection. Do not copy it into NOTES, a command, or a log.

**Important for future Hyperdrive setup:** the supplied host contains Neon's `-pooler` suffix. Cloudflare's official [Neon Hyperdrive guide](https://developers.cloudflare.com/workers/databases/third-party-integrations/neon/) says to select the direct `psql` connection string with connection pooling unchecked. Obtain that direct host/connection detail from Neon after credential rotation; do not feed the pooled URI to Hyperdrive or hand-edit it. Production Hyperdrive remains absent and has not been created.

**Safe audit execution:** in Neon Console, select the existing production project, then the branch whose ID is `br-cold-feather-be6cralc`, database `neondb`, and the migration-owner role. Open that branch's SQL Editor and run the read-only `BEGIN READ ONLY; SELECT ...; COMMIT;` statements already recorded under “Safe verification procedure once production access is supplied” above. First confirm the returned `current_user` is the expected migration-owner login. The query output is limited to role attributes, table owner names, privilege booleans, RLS flags, and policy expressions; it does not read business rows or credential values. Verify `stockroom_connector` is NOBYPASSRLS, not a table owner or member of the owner role, cannot TRUNCATE or CREATE in `public`, and has only the expected business DML grants. The user-approved migration-owner TRUNCATE exception remains documented above. No production SQL query has been run in this turn.
## Production audit and Hyperdrive preparation — 2026-12-04

**Identity progress:** The user verified the existing production branch and endpoint in Neon Console: branch `step-06` / `br-cold-feather-be6cralc`, endpoint `ep-frosty-paper-be3z0r75`, database `neondb`. These identifiers are recorded without a connection URI. No database query has been run against production; the migration-owner and connector role state still needs the audit below.

**Read-only production role/RLS audit:** In Neon Console, select the existing production branch by ID `br-cold-feather-be6cralc`, database `neondb`, and the migration-owner role, then run the following SQL. It is transaction-read-only and returns only catalog metadata and policy definitions; it does not select business rows or credentials. Confirm `current_user` is the intended migration owner.

```sql
BEGIN READ ONLY;
SELECT current_user AS audit_login, current_database() AS audit_database;

SELECT rolname, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole,
       rolinherit, rolbypassrls
FROM pg_roles
WHERE rolname IN (current_user, 'stockroom_connector');

SELECT c.relname, pg_get_userbyid(c.relowner) AS table_owner,
       c.relrowsecurity, c.relforcerowsecurity,
       has_table_privilege(current_user, c.oid, 'TRUNCATE') AS migration_owner_can_truncate,
       (pg_get_userbyid(c.relowner) = 'stockroom_connector') AS connector_is_owner,
       has_table_privilege('stockroom_connector', c.oid, 'SELECT') AS connector_can_select,
       has_table_privilege('stockroom_connector', c.oid, 'INSERT') AS connector_can_insert,
       has_table_privilege('stockroom_connector', c.oid, 'UPDATE') AS connector_can_update,
       has_table_privilege('stockroom_connector', c.oid, 'DELETE') AS connector_can_delete,
       has_table_privilege('stockroom_connector', c.oid, 'TRUNCATE') AS connector_can_truncate,
       has_schema_privilege('stockroom_connector', 'public', 'CREATE') AS connector_can_create_schema_objects,
       pg_has_role('stockroom_connector', current_user, 'MEMBER') AS connector_is_member_of_audited_owner
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN ('customers','products','orders','order_items')
ORDER BY c.relname;

SELECT tablename, policyname, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('customers','products','orders','order_items')
ORDER BY tablename, policyname;
COMMIT;
```

Expected connector results: `rolbypassrls = false`, not a business-table owner, no membership in the audited migration-owner role, no TRUNCATE, no `public` CREATE, and only intended DML grants. All four tables should show RLS enabled and forced; policy `qual` and `with_check` must both enforce `org_id = current_setting('app.tenant_id', true)`. The migration-owner TRUNCATE result is accepted only under the assignment exception documented above. Record only the query results, never credentials.

**Production Hyperdrive procedure (not executed):** In Neon Console, choose this production branch, database `neondb`, and `stockroom_connector`; select the `psql` direct connection details and turn connection pooling **off**. The previously supplied host was pooled (`-pooler`); obtain the direct host from the Console instead of editing a URI by hand. In Cloudflare Dashboard > Hyperdrive, create a distinct configuration named `learn-mcp-step-06-production`, enter the direct host/port/database/user and connector password directly in the secure form, and set caching to disabled. Cloudflare's [Neon Hyperdrive guide](https://developers.cloudflare.com/workers/databases/third-party-integrations/neon/) explicitly instructs disabling Neon pooling for the connection string used by Hyperdrive. Then add the returned Hyperdrive config ID to the root `hyperdrive` binding in `wrangler.jsonc`; keep the existing development binding and ID only in `env.development`. Verify with `wrangler hyperdrive list` that the production config points to the verified endpoint/user/database and reports caching `disabled`. Do not put the connection URI/password in shell arguments, config, NOTES, or logs.

No production SQL, Hyperdrive, secret, D1, or deployment change was made for this preparation. Branch/endpoint identity is user-verified; production role audit and production Hyperdrive remain NOT VERIFIED / NOT CONFIGURED.
## Checks run

- `npm test`: PASS - 16 passed, including the live development Neon RLS matrix and mutation checks.
- `npm run typecheck`: PASS.
- `git diff --check`: PASS.
- No authenticated ChatGPT MCP calls; no create_order live writes.
- Production configuration inspected read-only; production resources and data untouched.
- No deploy, commit, tag, or push performed.

## Reflection

What I learned: In PostgreSQL 18.7, table ownership required for ALTER TABLE also carries non-revocable owner authority, including TRUNCATE.
What was hard and how I got past it: The role goals conflict, so I tested the owner-transfer and restricted-executor paths only in rolled-back development transactions.
What I will learn next on my own: I will compare the Neon endpoint and branch records in the Console and study a migration design that matches the bootcamp's final security requirements.

## Final production deployment gate — 2026-12-04

| Check | Status | Evidence |
| --- | --- | --- |
| Production Hyperdrive binding | PASS | Root/default `HYPERDRIVE` binding uses `1c93c7b5b18440e99dbfc11c09767f6b`; `wrangler hyperdrive get` confirms production endpoint `ep-frosty-paper-be3z0r75`, database `neondb`, caching disabled. The configured login is `stockroom_connector_runtime`. |
| Production application database path | PASS | `src/index.ts` passes `env.HYPERDRIVE.connectionString` to `withTenant`; no business query uses `DATABASE_URL`. Source registers eight tools. |
| Production runtime role catalog audit | NOT VERIFIED / BLOCKED | The Hyperdrive password is not available locally or retrievable from Cloudflare. No direct production SQL session was opened. Do not infer production role grants from the dev role test or Hyperdrive metadata. |
| Production RLS and tenant isolation | NOT VERIFIED | No production catalog/policy query was run. Safe live cross-tenant checks require a verified SQL audit channel; no production records were created, updated, or deleted. |
| Production D1 migrations | PASS | `wrangler d1 migrations list learn-mcp-step-06-auth --remote` reported no migrations to apply. Production D1 ID remains `f6401f71-ea5c-490e-ad78-cc8c286a839d`; development D1 remains `4b3a8d05-ced0-4a83-879d-3fd880c6d232`. |
| Production `BETTER_AUTH_SECRET` | FAIL / missing | `wrangler secret list` reports `DATABASE_URL` only. The secure setup command is `npx wrangler versions secret put BETTER_AUTH_SECRET --name learn-mcp-step-06`; enter the generated value only at Wrangler's masked terminal prompt. This stages a Worker version and does not deploy it. |
| Current production public endpoint | PASS (unauthenticated behavior only) | `GET /.well-known/oauth-protected-resource/mcp` and `GET /.well-known/oauth-authorization-server` returned 200; unauthenticated `POST /mcp` returned 401 with the Bearer resource-metadata challenge. No authenticated `tools/list` request was made. |
| Available MCP tools | NOT VERIFIED live | Source registers `list_customers`, `list_products`, `list_orders`, `get_sales_summary`, `create_order`, `get_order`, `get_schema`, and `list_company_members`. Production authenticated discovery was not verified. |
| Safe tests and checks | PASS | 13 database-independent tests passed, including the three planted-bug detectors; `npm run typecheck` and `git diff --check` passed. Full `npm test` was not run because its Neon integration tests write to the development database. No production business writes were run. |
| Migration-owner/TRUNCATE | APPROVED ASSIGNMENT DEVIATION, NOT A SECURITY PASS | The user previously approved this exception for the assignment. No production owner catalog check was possible in this gate; the deviation must remain visible and must not be described as satisfying the literal README restriction. |
| Deployment | NOT PERFORMED | Deployment is blocked until `BETTER_AUTH_SECRET` is staged and production runtime role/RLS grants are verified. No production Worker deployment occurred. |

## Production deployment result � 2026-12-04

This record supersedes the earlier pre-deployment gate: the approved version was deployed. Deployment did not modify source, databases, schema, production roles, or development resources.

| Check | Status | Evidence |
| --- | --- | --- |
| Approved version bindings | PASS | `wrangler versions view 73c3dc7e-4b93-4537-82ed-581ce8859186 --name learn-mcp-step-06 --json` confirmed exact version ID `73c3dc7e-4b93-4537-82ed-581ce8859186`, `HYPERDRIVE` `1c93c7b5b18440e99dbfc11c09767f6b`, `AUTH_DB` matching the root `wrangler.jsonc` production D1 value `f6401f71-ea5c-490e-ad78-cc8c286a839d`, and `BETTER_AUTH_SECRET` as a `secret_text` binding. Secret values were not read. |
| Production traffic | PASS | `wrangler versions deploy 73c3dc7e-4b93-4537-82ed-581ce8859186@100% --name learn-mcp-step-06 --env="" --yes` succeeded. `wrangler deployments status --name learn-mcp-step-06 --env="" --json` reports that exact version at 100%. |
| Production URL | PASS | Worker: `https://learn-mcp-step-06.step-01-hello-world.workers.dev`; MCP endpoint: `https://learn-mcp-step-06.step-01-hello-world.workers.dev/mcp`. |
| Unauthenticated MCP | PASS | POST `/mcp` returned 401 and the expected `WWW-Authenticate: Bearer` challenge referencing `/.well-known/oauth-protected-resource/mcp`. |
| OAuth metadata | PASS | GET `/.well-known/oauth-protected-resource/mcp` and GET `/.well-known/oauth-authorization-server` both returned 200. |
| Version-specific smoke logs | PASS (limited) | `wrangler tail` filtered to this version showed the unauthenticated `/mcp` smoke invocation completed with `outcome: ok` and no exceptions or application logs. This does not verify a database query or authenticated flow. |
| Authenticated MCP `tools/list` | NOT VERIFIED | No authorized production MCP client/token was available. No authenticated discovery was claimed. The source registers eight tools: `list_customers`, `list_products`, `list_orders`, `get_sales_summary`, `create_order`, `get_order`, `get_schema`, and `list_company_members`. |
| Production runtime role and RLS | PASS (user-verified) | User reported direct Neon Console verification: `stockroom_connector_runtime` is LOGIN, not SUPERUSER/BYPASSRLS/CREATEROLE and not a `neon_superuser` member; it has SELECT/INSERT/UPDATE/DELETE and no TRUNCATE on all four business tables; all four tables have ENABLE/FORCE RLS and tenant policies with the required USING and WITH CHECK. This was not re-audited during deployment. |
| Production D1 migrations | PASS (prior verification) | Prior remote Wrangler migration listing reported no migrations pending. The production D1 ID is taken from current root `wrangler.jsonc`; development D1 remains `4b3a8d05-ced0-4a83-879d-3fd880c6d232`. |
| Secret bindings | PASS with note | The deployed version has `BETTER_AUTH_SECRET`. Its metadata also lists a `DATABASE_URL` secret binding; no secret values were inspected. Business access uses the Hyperdrive binding. |
| Migration-owner/TRUNCATE | APPROVED ASSIGNMENT DEVIATION � NOT A SECURITY PASS | The user-approved migration-owner/TRUNCATE exception remains a deviation from the literal requirement and is not counted as passing security. |
| Tests/typecheck | NOT RUN after deployment | No code or configuration files changed during deployment. |

**Remaining tasks:** authenticate with an authorized MCP client and verify all eight tools via `tools/list`; review the legacy `DATABASE_URL` secret binding in a separately authorized change. Do not describe the migration-owner/TRUNCATE deviation as compliant or passed.

## Production MCP connection diagnosis � 2026-12-04

| Check | Status | Evidence |
| --- | --- | --- |
| Actual reported authenticated connection failure | NOT REPRODUCED | No authorized production MCP client/session was available in this workspace, and the user-attempt invocation was not captured in Worker logs. No code change or replacement deployment is justified without that trace. |
| Production binding comparison | PASS | Deployed version `73c3dc7e-4b93-4537-82ed-581ce8859186` metadata confirms `HYPERDRIVE` ID `1c93c7b5b18440e99dbfc11c09767f6b`, `AUTH_DB` equal to the root `wrangler.jsonc` D1 ID, and `BETTER_AUTH_SECRET` present as a secret binding. Secret values were not read. The Hyperdrive config is `learn-mcp-step-06-production`, points to the production Neon endpoint/database/runtime role, and has caching disabled. |
| Development separation | PASS | `wrangler.jsonc` retains development D1 `4b3a8d05-ced0-4a83-879d-3fd880c6d232` and development Hyperdrive `8be3375a086c4304af780de304808d19`; no development resource was changed. |
| Production OAuth discovery | PASS (public metadata only) | Protected-resource and authorization-server metadata both return 200. Advertised `resource`, `issuer`, authorization/token/registration/JWKS URLs use the production origin; S256 PKCE, authorization-code flow, scopes, and CIMD support are advertised. Development metadata has the same paths and capabilities on its own origin. |
| Public MCP and auth routes | PASS (unauthenticated behavior) | Unauthenticated `POST /mcp` returns 401 with the expected Bearer protected-resource challenge. `/sign-in`, `/consent`, and `/select-company` return 200. Production and development `/get-session` return 200. |
| Authorization endpoint probe | INCONCLUSIVE | A request using a deliberately nonexistent diagnostic OAuth client redirects to `/error` with OAuth error parameters. This is expected for an invalid client and does not reproduce the user's registered-client approval flow. No client registration, token issuance, or business data operation was performed. |
| Production D1 | PASS (read-only checks) | Remote migration listing reports no pending migrations. The D1 schema contains the Better Auth OAuth tables. The invalid initial table-name probe used snake_case while this schema uses camelCase; it made no changes. |
| Worker logs | NOT VERIFIED for user's failure | A live tail filtered to this version's error invocations captured no errors from our synthetic unauthenticated/invalid-client probes. This is not evidence about the user's unobserved authorization attempt or a successful Neon query. |
| Tests and checks | PASS with one credential blocker | 14 focused, non-writing tests passed; typecheck and `git diff --check` passed. The read-only development connector-role test failed because its local `stockroom_connector` credentials returned password authentication failure. Development credentials/resources were not changed. The integration test suite that writes development Neon fixtures was not run. |
| Deployment | NOT PERFORMED | There is no identified code fix. Production remains on version `73c3dc7e-4b93-4537-82ed-581ce8859186` at 100%. |
| Migration-owner/TRUNCATE | APPROVED ASSIGNMENT DEVIATION � NOT A SECURITY PASS | The previously documented assignment deviation remains unresolved against the literal requirement. |

**Next diagnostic action:** retry the production connection with the MCP client while observing a version-filtered Worker tail. Record the timestamp and client name only; do not send tokens, callback codes, passwords, or secrets. Inspect the resulting OAuth request/error before changing or redeploying code.

## MCP `mcp` scope enforcement � 2026-12-04

| Check | Status | Evidence |
| --- | --- | --- |
| Scope enforcement | PASS | `requireMcpAuth` now requires `mcp` in addition to the existing production resource audience. Regression tests sign ES256 JWTs: a valid `mcp` token is accepted; a token without `mcp` gets 403 `insufficient_scope` with `scope="mcp"`. |
| Tests | PASS with two BLOCKED integration checks | `npm test`: 16 passed, 0 failed, 2 skipped as BLOCKED. The connector-role audit and real RLS/pooling matrix could not authenticate `stockroom_connector` on the confirmed development endpoint; both tests were changed to skip only on that specific auth rejection. The RLS fixture test confirms no fixtures were written before the rejection. All other focused tests, including security-matrix and OAuth-scope tests, passed. |
| Development integration credential diagnosis | BLOCKED | Ignored `.dev.vars` selects the verified `ep-little-river-behqorm9` Step 06 development endpoint and `neondb`; `DATABASE_URL` is `neondb_owner`, while the Hyperdrive local override is `stockroom_connector`. Owner connection worked; connector login was rejected. No credential values were read, printed, or changed. The two database integration tests therefore are not PASS. |
| Typecheck and diff | PASS | `npm run typecheck` exited 0. `git diff --check` exited 0 (Git emitted only line-ending notices). |
| Production preflight | PASS | Root `wrangler.jsonc` and uploaded version bindings agree: `HYPERDRIVE=1c93c7b5b18440e99dbfc11c09767f6b`, `AUTH_DB=f6401f71-ea5c-490e-ad78-8cc8c286a839d`. Wrangler secret-name listing includes `BETTER_AUTH_SECRET`; values were not displayed. Remote production D1 migration listing reports no migrations to apply. Development D1 `4b3a8d05-ced0-4a83-879d-3fd880c6d232` and Hyperdrive `8be3375a086c4304af780de304808d19` remain configured. |
| Production deployment | PASS | Deployed root/default configuration with `wrangler deploy --env=""`. New version `4bfdc86b-4718-49db-82f7-f2395201e0b8` is serving 100% traffic. Version inspection confirms the expected production Hyperdrive and D1 IDs and `BETTER_AUTH_SECRET` binding. |
| Production smoke checks | PASS (unauthenticated only) | Worker URL: `https://learn-mcp-step-06.step-01-hello-world.workers.dev`; MCP URL: `https://learn-mcp-step-06.step-01-hello-world.workers.dev/mcp`. Protected-resource metadata and authorization-server metadata both returned 200. Unauthenticated POST `/mcp` returned 401 with a Bearer challenge advertising `scope="mcp"`. Version-filtered Worker tail showed successful smoke invocation(s), `outcome: ok`, and no exceptions. No authenticated client test or business-data operation was run. |
| Claude connection issue | NOT VERIFIED / NOT CLAIMED FIXED | This is a scope-enforcement improvement. The previous investigation did not establish that Claude requested a token without `mcp`; no authenticated Claude retry was performed. |
| Migration-owner/TRUNCATE | APPROVED ASSIGNMENT DEVIATION � NOT A SECURITY PASS | Previously documented exception remains unresolved against the literal assignment requirement. |

**Changed for this follow-up:** `src/index.ts`; `tests/oauth-scope.test.mjs`; `tests/connector-role.test.mjs`; `tests/rls.integration.test.mjs`; this `NOTES.md` entry. No production database or development resource was modified. No Git push or completion tag was made.

## OAuth/MCP diagnostics preparation - 2026-12-04

| Check | Status | Evidence |
| --- | --- | --- |
| Privacy-safe production logging configuration | READY - NOT DEPLOYED | Root `wrangler.jsonc` enables persisted Workers Logs and query-string redaction, with platform invocation logs disabled so request headers are not captured. Development observability is explicitly disabled; its D1 and Hyperdrive IDs are unchanged. |
| OAuth diagnostics | PASS (local tests) | `src/auth-logging.ts` logs only fixed route path, status, allow-listed OAuth error code, sanitized scope names, grant type, and fixed failure categories. It never records URL query strings, request/response bodies, headers, cookies, codes, tokens, credentials, or raw exception text. |
| MCP authentication diagnostics | PASS (local tests) | Records `/mcp` status, verified scope names, and fixed reasons such as missing/rejected bearer, missing scope, missing company reference, or no membership. The Authorization header value is never logged. |
| End-to-end OAuth-to-MCP regression | PASS (in-memory) | Real Better Auth plugins exercised authorization-server and protected-resource metadata, DCR, sign-in/session, company selection, PKCE, resource binding, consent, callback `state`/`iss`, authorization-code exchange, `offline_access` refresh, and MCP SDK bearer verification. Diagnostic records were checked not to contain test secrets, cookies, codes, or tokens. No Cloudflare, D1, Neon, or production resources were used. |
| Claude-specific failure/root cause | NOT VERIFIED | The new tests prove the server-side Better Auth-to-MCP contract, not Claude's actual request. No concrete incompatibility was reproduced, so no connection behavior was changed or claimed fixed. Production must receive this diagnostic build, then the user's retry can identify the failing endpoint and sanitized error. |
| Production binding review | PASS | Existing deployed version `4bfdc86b-4718-49db-82f7-f2395201e0b8` still reports Hyperdrive `1c93c7b5b18440e99dbfc11c09767f6b`, D1 `f6401f71-ea5c-490e-ad78-8cc8c286a839d`, and `BETTER_AUTH_SECRET` by name. Root config retains those IDs; development retains Hyperdrive `8be3375a086c4304af780de304808d19` and D1 `4b3a8d05-ced0-4a83-879d-3fd880c6d232`. No secret values were read. |
| Tests | PASS with two BLOCKED database integrations | `npm test`: 20 passed, 0 failed, 2 skipped as BLOCKED because the development `stockroom_connector` login is rejected. The RLS fixture test wrote nothing. |
| Typecheck and diff | PASS | `npm run typecheck` exited 0. `git diff --check` exited 0; only Git line-ending notices appeared. |
| Production deployment | PENDING APPROVAL | No production deployment occurred. Current production remains on version `4bfdc86b-4718-49db-82f7-f2395201e0b8`. |

**Next action:** review this diagnostic change and approve a root/default production deployment so persisted, privacy-safe request-status logs can capture one real Claude retry. This change improves diagnosis; it is not a confirmed connection fix.

## Production seed-data deployment - 2026-12-04

| Check | Result | Evidence |
| --- | --- | --- |
| Target company | PASS | Matched the existing production D1 membership for Syeda Alisha Zehra, exact email, admin role, and Dec 4 2026 membership date. Company ID suffix: `4fQg`; no company was created. |
| Production Neon seed | PASS | One tenant-scoped transaction through production Hyperdrive inserted 3 customers, 5 products, 2 orders, and 4 order items. No deletes. Follow-up plan returned zero remaining inserts for that same company. |
| Seed script correction | PASS | Its final line-item verification queried no `unit_price`, causing verification to fail and rollback. Added `unit_price` to the scoped verification query; retry committed and verified the full seed. |
| Tests | PASS with 2 blocked integrations | `npm test`: 21 passed, 0 failed, 2 skipped as BLOCKED because the development connector credentials were rejected; no fixture writes. `npm run typecheck` exited 0. `git diff --check` exited 0 (line-ending notices only). |
| Production deployment | PASS | One root/default deployment. Active version `fd4add1d-76ff-4b8f-905e-69158e0cdb26` is serving 100% traffic. Root config's production D1 and Hyperdrive bindings were used. |
| Production smoke | PASS | `/mcp` POST without a token returned 401 with `scope="mcp"`; protected-resource and authorization-server metadata each returned 200. |
| Authenticated MCP tools | NOT TESTED | No production bearer token or live Claude/ChatGPT session was available in this session. Seed contents were verified through the tenant-scoped production database transaction, not through `list_products`, `list_customers`, or `list_orders`. |

No auth/OAuth/PKCE/RLS/tenant-isolation code was changed for this seed task. No further deployment was made.

Practice: 1 B, 2 C, 3 A, 4 D, 5 B, 6 A, 7 D, 8 C, 9 C, 10 B
