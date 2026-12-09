import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { neon } from "@neondatabase/serverless";

// Development uses the staging branch, so this baselines the staging database.
const expectedBranch = "step-21-staging";
const vars = readFileSync(".dev.vars", "utf8");
function localValue(name) {
  return vars
  .split(/\r?\n/)
  .find((line) => line.startsWith(`${name}=`))
  ?.slice(name.length + 1)
  .trim()
  .replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, (_, doubleQuoted, singleQuoted) => doubleQuoted ?? singleQuoted);
}
const databaseUrl = localValue("STEP_21_STAGING_SHARED_OWNER_URL");
const expectedHost = localValue("STEP_21_STAGING_NEON_HOST");
const expectedBranchId = localValue("STEP_21_STAGING_NEON_BRANCH_ID");

if (!databaseUrl || !expectedHost || expectedHost.startsWith("replace-with-") || !expectedBranchId || expectedBranchId.startsWith("replace-with-") || new URL(databaseUrl).hostname !== expectedHost) {
  throw new Error("Safety stop: configure the exact Step 21 staging endpoint and branch ID in ignored .dev.vars.");
}

const migrations = ["0000_great_the_liberteens", "0001_connector_role"].map((tag) => {
  const contents = readFileSync(`db/migrations/${tag}.sql`);
  const journal = JSON.parse(readFileSync("db/migrations/meta/_journal.json", "utf8"));
  const entry = journal.entries.find((migration) => migration.tag === tag);
  if (!entry) throw new Error(`Migration ${tag} has no journal entry.`);
  return { tag, hash: createHash("sha256").update(contents).digest("hex"), createdAt: entry.when };
});

const sql = neon(databaseUrl);
const expectedColumns = {
  customers: ["org_id:text:NO", "id:uuid:NO", "name:text:NO", "email:text:NO", "city:text:NO", "created_at:timestamp with time zone:NO"],
  products: ["org_id:text:NO", "id:uuid:NO", "sku:text:NO", "name:text:NO", "unit_price:numeric:NO", "created_at:timestamp with time zone:NO"],
  orders: ["org_id:text:NO", "id:uuid:NO", "customer_id:uuid:NO", "status:text:NO", "placed_at:timestamp with time zone:NO"],
  order_items: ["org_id:text:NO", "order_id:uuid:NO", "line_number:integer:NO", "product_id:uuid:NO", "quantity:integer:NO", "unit_price:numeric:NO"],
};
const expectedConstraints = [
  "customers_org_id_pk", "customers_org_email_unique", "products_org_id_pk",
  "products_org_sku_unique", "orders_org_id_pk", "orders_customer_org_fk",
  "order_items_org_order_line_pk", "order_items_order_org_fk", "order_items_product_org_fk",
].sort();

const tables = await sql`
  SELECT table_name FROM information_schema.tables
  WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
  ORDER BY table_name
`;
if (JSON.stringify(tables.map(({ table_name }) => table_name)) !== JSON.stringify(Object.keys(expectedColumns).sort())) {
  throw new Error("Safety stop: Step 21 staging tables do not match migration 0000.");
}

for (const [tableName, expected] of Object.entries(expectedColumns)) {
  const columns = await sql`
    SELECT column_name, data_type, is_nullable
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ${tableName}
    ORDER BY ordinal_position
  `;
  const actual = columns.map(({ column_name, data_type, is_nullable }) => `${column_name}:${data_type}:${is_nullable}`);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`Safety stop: ${tableName} columns do not match migration 0000.`);
  }
}

const constraints = await sql`
  SELECT conname FROM pg_constraint
  WHERE conrelid = ANY(ARRAY[
    'public.customers'::regclass, 'public.products'::regclass,
    'public.orders'::regclass, 'public.order_items'::regclass
  ])
    AND contype IN ('p', 'f', 'u')
  ORDER BY conname
`;
if (JSON.stringify(constraints.map(({ conname }) => conname).sort()) !== JSON.stringify(expectedConstraints)) {
  throw new Error("Safety stop: Step 21 staging constraints do not match migration 0000.");
}
const indexes = await sql`
  SELECT indexname FROM pg_indexes
  WHERE schemaname = 'public'
    AND tablename IN ('customers', 'products', 'orders', 'order_items')
  ORDER BY indexname
`;
const expectedIndexes = [
  "customers_org_email_unique", "customers_org_id_pk", "order_items_org_order_line_pk",
  "orders_org_id_pk", "products_org_id_pk", "products_org_sku_unique",
].sort();
if (JSON.stringify(indexes.map(({ indexname }) => indexname).sort()) !== JSON.stringify(expectedIndexes)) {
  throw new Error("Safety stop: Step 21 staging indexes do not match migration 0000.");
}
const foreignKeys = await sql`
  SELECT pg_get_constraintdef(oid) AS definition
  FROM pg_constraint
  WHERE contype = 'f'
    AND conrelid = ANY(ARRAY['public.orders'::regclass, 'public.order_items'::regclass])
`;
if (foreignKeys.length !== 3 || foreignKeys.some(({ definition }) => !definition.includes("(org_id,"))) {
  throw new Error("Safety stop: Step 21 staging foreign keys are not tenant-aware.");
}

const [role] = await sql`
  SELECT rolbypassrls, rolsuper, rolcreatedb, rolcreaterole, rolcanlogin
  FROM pg_roles WHERE rolname = 'learn_mcp_connector'
`;
const [rolePrivileges] = await sql`
  SELECT
    has_schema_privilege('learn_mcp_connector', 'public', 'CREATE') AS can_create_schema,
    bool_or(has_table_privilege('learn_mcp_connector', c.oid, 'TRUNCATE')) AS can_truncate
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname IN ('customers', 'products', 'orders', 'order_items')
`;
if (!role || role.rolbypassrls || role.rolsuper || role.rolcreatedb || role.rolcreaterole || !role.rolcanlogin ||
    rolePrivileges.can_create_schema || rolePrivileges.can_truncate) {
  throw new Error("Safety stop: connector-role postconditions do not match migration 0001.");
}

const [existing] = await sql`SELECT to_regclass('drizzle.__drizzle_migrations') AS history_table`;
if (existing.history_table) {
  const history = await sql`SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at`;
  const actual = history.map(({ hash, created_at }) => ({ hash, createdAt: Number(created_at) }));
  const expected = migrations.map(({ hash, createdAt }) => ({ hash, createdAt }));
  if (actual.length > expected.length ||
      JSON.stringify(actual) !== JSON.stringify(expected.slice(0, actual.length))) {
    throw new Error("Safety stop: an existing Drizzle history differs from the verified migrations.");
  }
  for (const migration of migrations.slice(actual.length)) {
    await sql`
      INSERT INTO drizzle.__drizzle_migrations (hash, created_at)
      VALUES (${migration.hash}, ${migration.createdAt})
    `;
  }
} else {
  await sql`CREATE SCHEMA IF NOT EXISTS drizzle`;
  await sql`CREATE TABLE drizzle.__drizzle_migrations (
    id SERIAL PRIMARY KEY,
    hash text NOT NULL,
    created_at bigint
  )`;
  for (const migration of migrations) {
    await sql`
      INSERT INTO drizzle.__drizzle_migrations (hash, created_at)
      VALUES (${migration.hash}, ${migration.createdAt})
    `;
  }
}
console.log(JSON.stringify({ branch: expectedBranch, branchId: expectedBranchId, schemaVerified: true, history: migrations.map(({ tag }) => tag) }));
