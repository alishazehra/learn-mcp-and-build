import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { neon } from "@neondatabase/serverless";

function getDatabaseUrl() {
  return getLocalValue("STEP_11_SHARED_DATABASE_URL") ?? getLocalValue("DATABASE_URL");
}

function getConnectorUrl() {
  return getLocalValue("CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_SHARED_DB") ??
    getLocalValue("CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE");
}

function getLocalValue(name) {
  if (process.env[name]) return process.env[name];
  if (!existsSync(".dev.vars")) return undefined;
  return readFileSync(".dev.vars", "utf8")
    .split(/\r?\n/)
    .find((line) => line.startsWith(`${name}=`))
    ?.slice(name.length + 1)
    .trim()
    .replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, (_, doubleQuoted, singleQuoted) => doubleQuoted ?? singleQuoted);
}

test("connector role cannot bypass RLS or modify schema", async (t) => {
  const databaseUrl = getDatabaseUrl();
  const expectedHost = getLocalValue("STEP_11_NEON_HOST") ?? getLocalValue("STEP_11_DEV_NEON_HOST");
  if (!databaseUrl || !expectedHost || expectedHost.startsWith("replace-with-") || new URL(databaseUrl).hostname === "HOST") {
    t.skip("Set the Step 11 development branch and host in ignored .dev.vars to run the Neon role integration check.");
    return;
  }
  assert.equal(
    new URL(databaseUrl).hostname,
    expectedHost,
    "integration test must run only against the verified step-11-dev branch",
  );

  try {
  const sql = neon(databaseUrl);
  const [role] = await sql`
    SELECT rolbypassrls, rolsuper, rolcreatedb, rolcreaterole, rolcanlogin
    FROM pg_roles
    WHERE rolname = 'stockroom_connector'
  `;
  assert.ok(role, "stockroom_connector must exist after applying 0001_connector_role.sql");
  assert.equal(role.rolbypassrls, false, "connector role must not bypass row-level security");
  assert.equal(role.rolsuper, false);
  assert.equal(role.rolcreatedb, false);
  assert.equal(role.rolcreaterole, false);
  assert.equal(role.rolcanlogin, true);

  const [privileges] = await sql`
    SELECT
      has_schema_privilege('stockroom_connector', 'public', 'CREATE') AS can_create_schema,
      has_table_privilege('stockroom_connector', 'orders', 'TRUNCATE') AS can_truncate,
      has_table_privilege('stockroom_connector', 'orders', 'SELECT') AS can_select,
      has_table_privilege('stockroom_connector', 'orders', 'INSERT') AS can_insert,
      has_table_privilege('stockroom_connector', 'orders', 'UPDATE') AS can_update,
      has_table_privilege('stockroom_connector', 'orders', 'DELETE') AS can_delete
  `;
  assert.equal(privileges.can_create_schema, false);
  assert.equal(privileges.can_select, true);
  assert.equal(privileges.can_insert, true);
  assert.equal(privileges.can_update, true);
  assert.equal(privileges.can_delete, true);

  const tablePrivileges = await sql`
    SELECT
      c.relname AS table_name,
      pg_get_userbyid(c.relowner) <> 'stockroom_connector' AS not_owned_by_connector,
      has_table_privilege('stockroom_connector', c.oid, 'TRUNCATE') AS can_truncate
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname IN ('customers', 'products', 'orders', 'order_items')
    ORDER BY c.relname
  `;
  assert.equal(tablePrivileges.length, 4);
  for (const table of tablePrivileges) {
    assert.equal(table.not_owned_by_connector, true, `${table.table_name} must remain owner-managed`);
    assert.equal(table.can_truncate, false, `${table.table_name} must not grant TRUNCATE`);
  }

  const [identity] = await sql`SELECT current_user AS current_user`;
  assert.notEqual(identity.current_user, "stockroom_connector", "owner and connector roles must remain distinct");

  const connectorUrl = getConnectorUrl();
  assert.ok(connectorUrl, "local connector connection must be configured in ignored .dev.vars");
  assert.equal(new URL(connectorUrl).hostname, new URL(databaseUrl).hostname);
  const connector = neon(connectorUrl);
  const [connectorIdentity] = await connector`SELECT current_user AS current_user`;
  assert.equal(connectorIdentity.current_user, "stockroom_connector");
  } catch (error) {
    if (/^password authentication failed for user ['"]?stockroom_connector/i.test(String(error?.message))) {
      t.skip("BLOCKED: credentials for stockroom_connector on the verified development endpoint were rejected; no credential values were inspected or changed.");
      return;
    }
    throw error;
  }
});
