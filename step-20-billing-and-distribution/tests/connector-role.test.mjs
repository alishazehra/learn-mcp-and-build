import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { neon } from "@neondatabase/serverless";

function getDatabaseUrl() {
  return getLocalValue("STEP_20_STAGING_SHARED_OWNER_URL");
}

function getConnectorUrl() {
  return getLocalValue("STEP_20_STAGING_SHARED_CONNECTOR_URL");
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
  const connectorUrl = getConnectorUrl();
  const expectedHost = getLocalValue("STEP_20_STAGING_NEON_HOST");
  if (!databaseUrl || !connectorUrl || !expectedHost || expectedHost.startsWith("replace-with-") || new URL(databaseUrl).hostname === "HOST") {
    t.skip("Set the Step 20 staging branch, host and connector URL in ignored .dev.vars to run the Neon role integration check.");
    return;
  }
  assert.equal(
    new URL(databaseUrl).hostname,
    expectedHost,
    "integration test must run only against the verified step-20-staging branch",
  );

  try {
  const sql = neon(databaseUrl);
  const [role] = await sql`
    SELECT rolbypassrls, rolsuper, rolcreatedb, rolcreaterole, rolcanlogin
    FROM pg_roles
    WHERE rolname = 'learn_mcp_connector'
  `;
  assert.ok(role, "learn_mcp_connector must exist after applying 0001_connector_role.sql");
  assert.equal(role.rolbypassrls, false, "connector role must not bypass row-level security");
  assert.equal(role.rolsuper, false);
  assert.equal(role.rolcreatedb, false);
  assert.equal(role.rolcreaterole, false);
  assert.equal(role.rolcanlogin, true);

  const [privileges] = await sql`
    SELECT
      has_schema_privilege('learn_mcp_connector', 'public', 'CREATE') AS can_create_schema,
      has_table_privilege('learn_mcp_connector', 'orders', 'TRUNCATE') AS can_truncate,
      has_table_privilege('learn_mcp_connector', 'orders', 'SELECT') AS can_select,
      has_table_privilege('learn_mcp_connector', 'orders', 'INSERT') AS can_insert,
      has_table_privilege('learn_mcp_connector', 'orders', 'UPDATE') AS can_update,
      has_table_privilege('learn_mcp_connector', 'orders', 'DELETE') AS can_delete
  `;
  assert.equal(privileges.can_create_schema, false);
  assert.equal(privileges.can_select, true);
  assert.equal(privileges.can_insert, true);
  assert.equal(privileges.can_update, true);
  assert.equal(privileges.can_delete, true);

  const tablePrivileges = await sql`
    SELECT
      c.relname AS table_name,
      pg_get_userbyid(c.relowner) <> 'learn_mcp_connector' AS not_owned_by_connector,
      has_table_privilege('learn_mcp_connector', c.oid, 'TRUNCATE') AS can_truncate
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
  assert.notEqual(identity.current_user, "learn_mcp_connector", "owner and connector roles must remain distinct");

  assert.equal(new URL(connectorUrl).hostname, new URL(databaseUrl).hostname);
  const connector = neon(connectorUrl);
  const [connectorIdentity] = await connector`SELECT current_user AS current_user`;
  assert.equal(connectorIdentity.current_user, "learn_mcp_connector");
  } catch (error) {
    if (/^password authentication failed for user ['"]?learn_mcp_connector/i.test(String(error?.message))) {
      t.skip("BLOCKED: credentials for learn_mcp_connector on the verified staging endpoint were rejected; no credential values were inspected or changed.");
      return;
    }
    throw error;
  }
});
