import { readFileSync } from "node:fs";
import { neon } from "@neondatabase/serverless";

const TARGET_ORG_ID = process.env.TARGET_ORG_ID;
if (!TARGET_ORG_ID) throw new Error("Set TARGET_ORG_ID to the signed-in company ID before seeding.");

const customers = [
  ["10000000-0000-4000-8000-000000000001", "Amara Okafor", "amara.okafor@example.com", "Chicago"],
  ["10000000-0000-4000-8000-000000000002", "Noah Williams", "noah.williams@example.com", "Austin"],
  ["10000000-0000-4000-8000-000000000003", "Sofia Patel", "sofia.patel@example.com", "Seattle"],
  ["10000000-0000-4000-8000-000000000004", "Mateo Rivera", "mateo.rivera@example.com", "Denver"],
  ["10000000-0000-4000-8000-000000000005", "Grace Kim", "grace.kim@example.com", "Boston"],
];

const products = [
  ["20000000-0000-4000-8000-000000000001", "LAP-14", "Alder 14-inch laptop", 1299.00],
  ["20000000-0000-4000-8000-000000000002", "PHN-PRO", "Pioneer Pro phone", 799.00],
  ["20000000-0000-4000-8000-000000000003", "MON-27", "Summit 27-inch monitor", 249.00],
  ["20000000-0000-4000-8000-000000000004", "DOC-USBC", "Universal USB-C dock", 149.00],
  ["20000000-0000-4000-8000-000000000005", "MSE-WL", "Wireless ergonomic mouse", 29.00],
  ["20000000-0000-4000-8000-000000000006", "KEY-MECH", "Quiet mechanical keyboard", 89.00],
  ["20000000-0000-4000-8000-000000000007", "CHR-ERG", "Ergonomic office chair", 329.00],
  ["20000000-0000-4000-8000-000000000008", "HDP-NC", "Noise-cancelling headset", 199.00],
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

function localDatabaseUrl() {
  const vars = readFileSync(".dev.vars", "utf8");
  const line = vars.split(/\r?\n/).find((entry) => entry.startsWith("DATABASE_URL="));
  return line?.slice("DATABASE_URL=".length).trim().replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, (_, doubleQuoted, singleQuoted) => doubleQuoted ?? singleQuoted);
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
  const updateSql = updates.map((column) => `"${column}" = EXCLUDED."${column}"`).join(", ");
  return {
    query: `INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(", ")}) VALUES ${groups.join(", ")} ON CONFLICT (${conflictTarget.map((column) => `"${column}"`).join(", ")}) DO UPDATE SET ${updateSql}`,
    values,
  };
}

async function upsert(sql, table, columns, rows, conflictTarget, updates, chunkSize = rows.length) {
  for (let offset = 0; offset < rows.length; offset += chunkSize) {
    const statement = insertStatement(table, columns, rows.slice(offset, offset + chunkSize), conflictTarget, updates);
    await sql.query(statement.query, statement.values);
  }
}

const databaseUrl = process.env.DATABASE_URL ?? localDatabaseUrl();
if (!databaseUrl) throw new Error("Set DATABASE_URL or add it to .dev.vars before seeding.");

const sql = neon(databaseUrl);

await upsert(sql, "customers", ["org_id", "id", "name", "email", "city"],
  customers.map(([id, name, email, city]) => [TARGET_ORG_ID, id, name, email, city]),
  ["org_id", "id"], ["name", "email", "city"]);

await upsert(sql, "products", ["org_id", "id", "sku", "name", "unit_price"],
  products.map(([id, sku, name, unitPrice]) => [TARGET_ORG_ID, id, sku, name, unitPrice]),
  ["org_id", "id"], ["sku", "name", "unit_price"]);

await upsert(sql, "orders", ["org_id", "id", "customer_id", "status", "placed_at"],
  orders.map(([id, customerId, status, placedAt]) => [TARGET_ORG_ID, id, customerId, status, placedAt]),
  ["org_id", "id"], ["customer_id", "status", "placed_at"]);

await upsert(sql, "order_items", ["org_id", "order_id", "line_number", "product_id", "quantity", "unit_price"],
  orderItems.map(([orderId, lineNumber, productId, quantity, unitPrice]) => [TARGET_ORG_ID, orderId, lineNumber, productId, quantity, unitPrice]),
  ["org_id", "order_id", "line_number"], ["product_id", "quantity", "unit_price"], 10);

// These use the same org-scoped ordering and limits as the MCP list tools.
const [customerRows, productRows, orderRows] = await Promise.all([
  sql.query("SELECT id, name, email, city, created_at AS \"createdAt\" FROM customers WHERE org_id = $1 ORDER BY name, id LIMIT 100 OFFSET 0", [TARGET_ORG_ID]),
  sql.query("SELECT id, sku, name, unit_price AS \"unitPrice\", created_at AS \"createdAt\" FROM products WHERE org_id = $1 ORDER BY name, id LIMIT 100 OFFSET 0", [TARGET_ORG_ID]),
  sql.query("SELECT orders.id, orders.customer_id AS \"customerId\", customers.name AS \"customerName\", orders.status, orders.placed_at AS \"placedAt\" FROM orders INNER JOIN customers ON orders.org_id = customers.org_id AND orders.customer_id = customers.id WHERE orders.org_id = $1 ORDER BY orders.placed_at, orders.id LIMIT 100 OFFSET 0", [TARGET_ORG_ID]),
]);

const counts = {
  orgId: TARGET_ORG_ID,
  list_customers: customerRows.length,
  list_products: productRows.length,
  list_orders: orderRows.length,
};
if (counts.list_customers !== 5 || counts.list_products !== 8 || counts.list_orders !== 10) {
  throw new Error(`Seed verification failed: ${JSON.stringify(counts)}`);
}
console.log(JSON.stringify(counts));

