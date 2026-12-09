import assert from "node:assert/strict";
import { test } from "node:test";
import { importPriceListRows, importSummary, parsePriceListCsv } from "../src/db/imports.ts";
import { withTenantClient } from "../src/db/index.ts";

const ALISHA = "org-alisha-traders";
const LAHORE = "org-lahore-distributors";

function csvOf(count, bad = 0) {
  const lines = ["supplier_sku,product_name,price,stock_qty"];
  for (let index = 1; index <= count - bad; index += 1) {
    lines.push(`SKU-${index},Product ${index},${(index % 50) + 1}.50,${index % 10}`);
  }
  if (bad >= 1) lines.push(",Missing SKU,10.00,5");
  if (bad >= 2) lines.push("SKU-NEG,Negative price,-1,5");
  if (bad >= 3) lines.push("SKU-QTY,Bad quantity,10.00,1.5");
  if (bad >= 4) lines.push("SKU-1,Duplicate SKU,10.00,5");
  if (bad >= 5) lines.push("SKU-NONAME,,10.00,5");
  return lines.join("\n");
}

/** A fake tenant database: each company has its own products and movements. */
function tenantDatabase() {
  const products = new Map();
  const movements = [];
  let tenant;
  return {
    products,
    movements,
    async connect() {},
    async end() {},
    async query(sql, values = []) {
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
      if (sql.startsWith("SELECT set_config('app.tenant_id'")) { tenant = values[0]; return { rows: [] }; }
      if (sql.startsWith("INSERT INTO products")) {
        const [orgId, sku] = values;
        assert.equal(orgId, tenant, "a product must be written for the current tenant only");
        if (sku === "SKU-BOOM") throw new Error("insert refused by database");
        const key = `${orgId}|${sku}`;
        const id = products.get(key) ?? `product-${products.size + 1}`;
        products.set(key, id);
        return { rows: [{ id }] };
      }
      if (sql.startsWith("INSERT INTO stock_movements")) {
        const [orgId, productId, delta] = values;
        assert.equal(orgId, tenant, "a movement must be written for the current tenant only");
        movements.push({ orgId, productId, delta });
        return { rows: [] };
      }
      return { rows: [] };
    },
  };
}

async function runAs(client, orgId, rows) {
  return withTenantClient(client, orgId, (tx) => importPriceListRows(tx, orgId, "user-1", rows));
}

test("500 rows with 5 bad rows import 495 and report the 5 reasons", async () => {
  const parsed = parsePriceListCsv(csvOf(500, 5));
  assert.equal(parsed.rows.length, 495);
  assert.equal(parsed.failures.length, 5);
  assert.match(parsed.failures.map((row) => row.reason).join(" | "), /supplier_sku is empty/);
  assert.match(parsed.failures.map((row) => row.reason).join(" | "), /not a positive number/);
  assert.match(parsed.failures.map((row) => row.reason).join(" | "), /not a whole number/);
  assert.match(parsed.failures.map((row) => row.reason).join(" | "), /duplicate supplier_sku/);
  assert.match(parsed.failures.map((row) => row.reason).join(" | "), /product_name is empty/);

  const client = tenantDatabase();
  const result = await runAs(client, ALISHA, parsed.rows);
  assert.equal(result.imported, 495);
  assert.equal(result.failed.length, 0);
  assert.match(importSummary(result), /^imported 495 rows, failed 0 rows/);
  assert.ok([...client.products.keys()].every((key) => key.startsWith(`${ALISHA}|`)));
});

test("Alisha's import never creates products for Lahore", async () => {
  const client = tenantDatabase();
  const alishaRows = parsePriceListCsv(csvOf(10)).rows;
  const lahoreRows = parsePriceListCsv("supplier_sku,product_name,price,stock_qty\nFLOUR-10,Lahore Flour,9.00,4").rows;

  await runAs(client, ALISHA, alishaRows);
  await runAs(client, LAHORE, lahoreRows);

  const alishaSkus = [...client.products.keys()].filter((key) => key.startsWith(`${ALISHA}|`));
  const lahoreSkus = [...client.products.keys()].filter((key) => key.startsWith(`${LAHORE}|`));
  assert.equal(alishaSkus.length, 10);
  assert.equal(lahoreSkus.length, 1);
  assert.ok(!alishaSkus.includes(`${ALISHA}|FLOUR-10`), "Lahore's SKU must not appear under Alisha");
  assert.ok(client.movements.every((movement) => movement.orgId === ALISHA || movement.orgId === LAHORE));
  assert.equal(client.movements.filter((movement) => movement.orgId === LAHORE).length, 1);
});

test("a row that fails in the database is reported and the rest still import", async () => {
  const client = tenantDatabase();
  const rows = [
    { line: 2, supplierSku: "SKU-OK", productName: "Fine", price: 5, stockQty: 1 },
    { line: 3, supplierSku: "SKU-BOOM", productName: "Broken", price: 5, stockQty: 1 },
    { line: 4, supplierSku: "SKU-AFTER", productName: "Still processed", price: 5, stockQty: 1 },
  ];
  const result = await runAs(client, ALISHA, rows);
  assert.equal(result.imported, 2);
  assert.deepEqual(result.failed, [{ line: 3, reason: "insert refused by database" }]);
  assert.ok(client.products.has(`${ALISHA}|SKU-AFTER`), "a failed row must not stop the next one");
});

test("a CSV without the required columns is refused before any write", () => {
  assert.throws(() => parsePriceListCsv("sku,name\nA,B"), /missing column/);
});
