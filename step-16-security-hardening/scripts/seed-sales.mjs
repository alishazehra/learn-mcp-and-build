import { readFileSync } from "node:fs";
import { Client } from "pg";

const TEST_ORG_ID = "org_test_sales_demo";

const customers = [
  ["10000000-0000-4000-8000-000000000001", "Amara Okafor", "amara.okafor@example.com", "Chicago"],
  ["10000000-0000-4000-8000-000000000002", "Noah Williams", "noah.williams@example.com", "Austin"],
  ["10000000-0000-4000-8000-000000000003", "Sofia Patel", "sofia.patel@example.com", "Seattle"],
  ["10000000-0000-4000-8000-000000000004", "Mateo Rivera", "mateo.rivera@example.com", "Denver"],
  ["10000000-0000-4000-8000-000000000005", "Grace Kim", "grace.kim@example.com", "Boston"],
];

const products = [
  ["20000000-0000-4000-8000-000000000001", "LAP-14", "Alder 14-inch laptop", 1299.00, "A lightweight 14-inch laptop for everyday work and travel."],
  ["20000000-0000-4000-8000-000000000002", "PHN-PRO", "Pioneer Pro phone", 799.00, "A professional smartphone with a high-resolution camera and long battery life."],
  ["20000000-0000-4000-8000-000000000003", "MON-27", "Summit 27-inch monitor", 249.00, "A 27-inch monitor with a sharp display for office and creative work."],
  ["20000000-0000-4000-8000-000000000004", "DOC-USBC", "Universal USB-C dock", 149.00, "A universal USB-C dock that connects laptops to displays and peripherals."],
  ["20000000-0000-4000-8000-000000000005", "MSE-WL", "Wireless ergonomic mouse", 29.00, "A wireless ergonomic mouse designed for comfortable all-day use."],
  ["20000000-0000-4000-8000-000000000006", "KEY-MECH", "Quiet mechanical keyboard", 89.00, "A quiet mechanical keyboard for comfortable, focused office work."],
  ["20000000-0000-4000-8000-000000000007", "CHR-ERG", "Ergonomic office chair", 329.00, "An adjustable ergonomic office chair with support for long work sessions."],
  ["20000000-0000-4000-8000-000000000008", "HDP-NC", "Noise-cancelling headset", 199.00, "A noise-cancelling headset for clear calls and focused listening."],
];

const orders = [
  ["30000000-0000-4000-8000-000000000001", customers[0][0], "completed", "2026-01-12T10:15:00.000Z"],
  ["30000000-0000-4000-8000-000000000002", customers[1][0], "processing", "2026-02-02T14:30:00.000Z"],
  ["30000000-0000-4000-8000-000000000003", customers[2][0], "shipped", "2026-02-18T09:05:00.000Z"],
  ["30000000-0000-4000-8000-000000000004", customers[3][0], "completed", "2026-03-07T16:45:00.000Z"],
  ["30000000-0000-4000-8000-000000000005", customers[4][0], "completed", "2026-03-25T11:20:00.000Z"],
  ["30000000-0000-4000-8000-000000000006", customers[0][0], "completed", "2026-04-02T13:10:00.000Z"],
  ["30000000-0000-4000-8000-000000000007", customers[1][0], "pending", "2026-04-15T08:50:00.000Z"],
  ["30000000-0000-4000-8000-000000000008", customers[2][0], "shipped", "2026-05-01T12:00:00.000Z"],
  ["30000000-0000-4000-8000-000000000009", customers[3][0], "completed", "2026-05-22T17:25:00.000Z"],
  ["30000000-0000-4000-8000-000000000010", customers[4][0], "paid", "2026-06-10T10:40:00.000Z"],
];

const orderItems = [
  [orders[0][0], 1, products[0][0], 1, 1299.00], [orders[0][0], 2, products[3][0], 1, 149.00], [orders[0][0], 3, products[4][0], 2, 29.00],
  [orders[1][0], 1, products[1][0], 2, 749.00], [orders[1][0], 2, products[7][0], 2, 199.00],
  [orders[2][0], 1, products[2][0], 2, 249.00], [orders[2][0], 2, products[5][0], 1, 89.00],
  [orders[3][0], 1, products[4][0], 3, 29.00], [orders[3][0], 2, products[5][0], 2, 89.00],
  [orders[4][0], 1, products[6][0], 1, 329.00], [orders[4][0], 2, products[2][0], 1, 249.00],
  [orders[5][0], 1, products[1][0], 1, 799.00], [orders[5][0], 2, products[7][0], 1, 189.00],
  [orders[6][0], 1, products[0][0], 1, 1249.00], [orders[6][0], 2, products[7][0], 2, 199.00],
  [orders[7][0], 1, products[6][0], 2, 319.00], [orders[7][0], 2, products[5][0], 2, 89.00],
  [orders[8][0], 1, products[3][0], 1, 149.00], [orders[8][0], 2, products[4][0], 2, 29.00],
  [orders[9][0], 1, products[2][0], 1, 249.00], [orders[9][0], 2, products[5][0], 1, 89.00],
];

function localValue(name) {
  const vars = readFileSync(".dev.vars", "utf8");
  return vars.split(/\r?\n/).find((line) => line.startsWith(`${name}=`))
    ?.slice(name.length + 1).trim()
    .replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, (_, doubleQuoted, singleQuoted) => doubleQuoted ?? singleQuoted);
}

function insertStatement(table, columns, rows, conflictTarget, updates) {
  const values = [];
  const groups = rows.map((row) => {
    const placeholders = row.map((value) => {
      values.push(value);
      return `$${values.length}`;
    });
    return `(${placeholders.join(", ")})`;
  });
  const conflictAction = updates.length === 0
    ? "DO NOTHING"
    : `DO UPDATE SET ${updates.map((column) => `"${column}" = EXCLUDED."${column}"`).join(", ")}`;
  return {
    query: `INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(", ")}) VALUES ${groups.join(", ")} ON CONFLICT (${conflictTarget.map((column) => `"${column}"`).join(", ")}) ${conflictAction}`,
    values,
  };
}

async function upsert(sql, table, columns, rows, conflictTarget, updates, chunkSize = rows.length) {
  for (let offset = 0; offset < rows.length; offset += chunkSize) {
    const statement = insertStatement(table, columns, rows.slice(offset, offset + chunkSize), conflictTarget, updates);
    await sql.query(statement.query, statement.values);
  }
}

const expectedHost = process.env.STEP_16_NEON_HOST ?? localValue("STEP_16_NEON_HOST");
if (!expectedHost || expectedHost.startsWith("replace-with-")) {
  throw new Error("Safety stop: set STEP_16_NEON_HOST in ignored .dev.vars before seeding.");
}

const targets = [
  ["shared", "STEP_16_SHARED_DATABASE_URL", "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_SHARED"],
  ["tenant-1", "STEP_16_ENTERPRISE_DATABASE_URL", "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_TENANT_1"],
];
const results = {};
for (const [label, ownerKey, connectorKey] of targets) {
  const ownerUrl = process.env[ownerKey] ?? localValue(ownerKey);
  const connectorUrl = process.env[connectorKey] ?? localValue(connectorKey);
  if (!ownerUrl || !connectorUrl) throw new Error(`Set the Step 16 ${label} owner and connector URLs in ignored .dev.vars.`);
  const owner = new URL(ownerUrl);
  const connector = new URL(connectorUrl);
  if (owner.hostname !== expectedHost || connector.hostname !== owner.hostname || connector.pathname !== owner.pathname) {
    throw new Error(`Safety stop: the ${label} seed URL must match its configured Step 16 database.`);
  }

  const sql = new Client({ connectionString: connectorUrl });
  await sql.connect();
  try {
    const role = await sql.query(`SELECT current_database() AS database, current_user = 'stockroom_connector' AS connector,
      r.rolsuper, r.rolbypassrls, r.rolcreatedb, r.rolcreaterole,
      has_schema_privilege(current_user, 'public', 'CREATE') AS can_create_schema
      FROM pg_roles r WHERE r.rolname = current_user`);
    const current = role.rows[0];
    if (current?.database !== decodeURIComponent(owner.pathname.slice(1)) || !current.connector ||
        current.rolsuper || current.rolbypassrls || current.rolcreatedb || current.rolcreaterole || current.can_create_schema) {
      throw new Error(`Safety stop: the ${label} seed connection is not the least-privilege tenant connector.`);
    }

    await sql.query("BEGIN");
    await sql.query("SELECT set_config('app.tenant_id', $1, true)", [TEST_ORG_ID]);
    await upsert(sql, "customers", ["org_id", "id", "name", "email", "city"],
      customers.map(([id, name, email, city]) => [TEST_ORG_ID, id, name, email, city]),
      ["org_id", "id"], ["name", "email", "city"]);
  await upsert(sql, "products", ["org_id", "id", "sku", "name", "unit_price", "description"],
    products.map(([id, sku, name, unitPrice, description]) => [TEST_ORG_ID, id, sku, name, unitPrice, description]),
    ["org_id", "id"], ["sku", "name", "unit_price", "description"]);
    await upsert(sql, "orders", ["org_id", "id", "customer_id", "status", "placed_at"],
      orders.map(([id, customerId, status, placedAt]) => [TEST_ORG_ID, id, customerId, status, placedAt]),
      ["org_id", "id"], ["customer_id", "status", "placed_at"]);
    await upsert(sql, "order_items", ["org_id", "order_id", "line_number", "product_id", "quantity", "unit_price"],
      orderItems.map(([orderId, lineNumber, productId, quantity, unitPrice]) => [TEST_ORG_ID, orderId, lineNumber, productId, quantity, unitPrice]),
      ["org_id", "order_id", "line_number"], [], 10);

    const customerRows = await sql.query("SELECT id FROM customers WHERE org_id = $1 ORDER BY name, id LIMIT 100", [TEST_ORG_ID]);
    const productRows = await sql.query("SELECT id FROM products WHERE org_id = $1 ORDER BY name, id LIMIT 100", [TEST_ORG_ID]);
    const orderRows = await sql.query(
      `SELECT orders.id FROM orders
       INNER JOIN customers ON orders.org_id = customers.org_id AND orders.customer_id = customers.id
       WHERE orders.org_id = $1 ORDER BY orders.placed_at, orders.id LIMIT 100`,
      [TEST_ORG_ID],
    );
    if (customerRows.rowCount !== 5 || productRows.rowCount !== 8 || orderRows.rowCount !== 10) {
      throw new Error(`Seed verification failed for ${label}.`);
    }
    await sql.query("COMMIT");
    results[label] = { list_customers: customerRows.rowCount, list_products: productRows.rowCount, list_orders: orderRows.rowCount };
  } catch (error) {
    await sql.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await sql.end();
  }
}
console.log(JSON.stringify(results));
