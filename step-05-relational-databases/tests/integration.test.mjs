import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool, neon } from "@neondatabase/serverless";
import { isUuid } from "../src/order-id.ts";
import { compareQuestion, questionSchema, runQuestionQuery } from "../src/sales-queries.ts";

const databaseUrl = process.env.STEP05_TEST_DATABASE_URL;
const questionNames = questionSchema.options;

test("all ten fixed business questions and comparisons execute against isolated Neon demo data", {
  skip: !databaseUrl && "Set STEP05_TEST_DATABASE_URL through scripts/test-neon-integration.mjs.",
}, async () => {
  const sql = neon(databaseUrl);
  const migrationRows = await sql`SELECT name FROM public.step05_schema_migrations ORDER BY name`;
  assert.deepEqual(migrationRows.map(({ name }) => name), [
    "0001_flat_sales.sql",
    "0002_first_normal_form.sql",
    "0003_second_normal_form.sql",
    "0004_third_normal_form.sql",
  ]);
  const [{ count: flatCount }] = await sql`SELECT count(*)::int AS count FROM staging.flat_sales WHERE org_id='org_demo'`;
  const [{ count: itemCount }] = await sql`SELECT count(*)::int AS count FROM order_items WHERE org_id='org_demo'`;
  assert.ok(flatCount > 0, "the isolated branch has staging demo rows");
  assert.ok(itemCount > 0, "the isolated branch has normalized demo rows");

  for (const question of questionNames) {
    const normalizedRows = await runQuestionQuery(sql.query.bind(sql), question, "org_demo", "normalized");
    const flatRows = await runQuestionQuery(sql.query.bind(sql), question, "org_demo", "flat");
    const comparison = await compareQuestion(sql.query.bind(sql), question, "org_demo");
    assert.ok(Array.isArray(normalizedRows), `${question}: normalized result is an array`);
    assert.ok(Array.isArray(flatRows), `${question}: flat result is an array`);
    assert.deepEqual(comparison.normalized, normalizedRows, `${question}: comparison uses the named normalized query`);
    assert.deepEqual(comparison.flat, flatRows, `${question}: comparison uses the matching flat query`);
    assert.equal(comparison.question, question);
    assert.equal(comparison.equal, question !== "revenue_by_city", `${question}: expected semantic comparison`);
  }

  const allProductRevenue = await sql`SELECT p.name, sum(i.quantity)::int AS units, sum(i.quantity*i.unit_price)::numeric(12,2)::text AS revenue FROM products p JOIN order_items i ON i.org_id=p.org_id AND i.product_id=p.id WHERE p.org_id='org_demo' GROUP BY p.org_id,p.id,p.name`;
  const expectedTopFive = [...allProductRevenue]
    .sort((a, b) => Number(b.revenue) - Number(a.revenue) || a.name.localeCompare(b.name))
    .slice(0, 5);
  const normalizedTopFive = await runQuestionQuery(sql.query.bind(sql), "top_products", "org_demo", "normalized");
  const flatTopFive = await runQuestionQuery(sql.query.bind(sql), "top_products", "org_demo", "flat");
  assert.equal(normalizedTopFive.length, 5);
  assert.equal(flatTopFive.length, 5);
  assert.deepEqual(normalizedTopFive.map(({ name, units, revenue }) => ({ name, units, revenue: String(revenue) })), expectedTopFive);
  for (const rows of [normalizedTopFive, flatTopFive]) {
    for (let i = 1; i < rows.length; i++) {
      assert.ok(Number(rows[i - 1].revenue) >= Number(rows[i].revenue), "top products are ranked by descending historical revenue");
    }
  }
});

test("Neon enforces tenant-scoped references, query scoping, and historical sale prices", {
  skip: !databaseUrl && "Set STEP05_TEST_DATABASE_URL through scripts/test-neon-integration.mjs.",
}, async () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const client = await pool.connect();
  const id = () => randomUUID();
  const orgA = `it-a-${id()}`;
  const orgB = `it-b-${id()}`;
  const customerA = id();
  const customerB = id();
  const categoryA = id();
  const categoryB = id();
  const productA = id();
  const productB = id();
  const orderA = id();
  const orderB = id();
  const now = new Date();
  const fkChecks = [];

  try {
    const legacyOrder = await client.query(
      "SELECT id::text AS id FROM orders WHERE org_id='org_demo' AND id::text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' ORDER BY id LIMIT 1",
    );
    assert.ok(legacyOrder.rows.length > 0, "demo data includes PostgreSQL UUID values without RFC version bits");
    const orderId = legacyOrder.rows[0].id;
    assert.equal(isUuid(orderId), true, "get_order accepts canonical PostgreSQL UUIDs");
    const retrieved = await client.query(
      `SELECT o.id::text AS id, c.name AS customer, o.status, i.line_number, p.sku, p.name AS product,
              i.quantity, i.unit_price::text AS sale_price
       FROM orders o
       JOIN customers c ON c.org_id=o.org_id AND c.id=o.customer_id
       JOIN order_items i ON i.org_id=o.org_id AND i.order_id=o.id
       JOIN products p ON p.org_id=i.org_id AND p.id=i.product_id
       WHERE o.org_id='org_demo' AND o.id=$1 ORDER BY i.line_number`,
      [orderId],
    );
    assert.ok(retrieved.rows.length > 0, "the UUID-scoped order retrieval returns its existing order lines");
    assert.ok(retrieved.rows.every(({ id }) => id === orderId));
    assert.ok(retrieved.rows.every(({ sale_price }) => Number(sale_price) >= 0), "order retrieval returns stored historical sale prices");

    await client.query("BEGIN");
    await client.query("INSERT INTO customers(org_id,id,name,email,city) VALUES ($1,$2,'Test A',$3,'Test City')", [orgA, customerA, `${customerA}@test.invalid`]);
    await client.query("INSERT INTO customers(org_id,id,name,email,city) VALUES ($1,$2,'Test B',$3,'Test City')", [orgB, customerB, `${customerB}@test.invalid`]);
    await client.query("INSERT INTO categories(org_id,id,name) VALUES ($1,$2,'Test A')", [orgA, categoryA]);
    await client.query("INSERT INTO categories(org_id,id,name) VALUES ($1,$2,'Test B')", [orgB, categoryB]);
    await client.query("INSERT INTO products(org_id,id,category_id,sku,name,unit_price) VALUES ($1,$2,$3,$4,'Test A',10)", [orgA, productA, categoryA, `A-${productA}`]);
    await client.query("INSERT INTO products(org_id,id,category_id,sku,name,unit_price) VALUES ($1,$2,$3,$4,'Test B',99)", [orgB, productB, categoryB, `B-${productB}`]);
    await client.query("INSERT INTO orders(org_id,id,customer_id,status,placed_at) VALUES ($1,$2,$3,'completed',$4)", [orgA, orderA, customerA, now]);
    await client.query("INSERT INTO orders(org_id,id,customer_id,status,placed_at) VALUES ($1,$2,$3,'completed',$4)", [orgB, orderB, customerB, now]);
    await client.query("INSERT INTO order_items(org_id,order_id,line_number,product_id,quantity,unit_price) VALUES ($1,$2,1,$3,1,5)", [orgA, orderA, productA]);
    await client.query("INSERT INTO order_items(org_id,order_id,line_number,product_id,quantity,unit_price) VALUES ($1,$2,1,$3,1,99)", [orgB, orderB, productB]);

    const query = async (statement, parameters) => (await client.query(statement, parameters)).rows;
    const [tenantARevenue] = await runQuestionQuery(query, "monthly_revenue", orgA, "normalized");
    const [tenantBRevenue] = await runQuestionQuery(query, "monthly_revenue", orgB, "normalized");
    assert.equal(tenantARevenue.revenue, "5.00");
    assert.equal(tenantBRevenue.revenue, "99.00");

    const expectForeignKeyRejection = async (label, statement, parameters) => {
      await client.query("SAVEPOINT tenant_fk_check");
      try {
        await client.query(statement, parameters);
        assert.fail(`${label} was accepted`);
      } catch (error) {
        assert.equal(error.code, "23503", `${label} must fail with a foreign-key violation`);
        fkChecks.push(label);
      } finally {
        await client.query("ROLLBACK TO SAVEPOINT tenant_fk_check");
        await client.query("RELEASE SAVEPOINT tenant_fk_check");
      }
    };
    await expectForeignKeyRejection("product to another tenant category",
      "INSERT INTO products(org_id,id,category_id,sku,name,unit_price) VALUES ($1,$2,$3,$4,'bad',1)", [orgA, id(), categoryB, `BAD-${id()}`]);
    await expectForeignKeyRejection("order to another tenant customer",
      "INSERT INTO orders(org_id,id,customer_id,status,placed_at) VALUES ($1,$2,$3,'completed',$4)", [orgA, id(), customerB, now]);
    await expectForeignKeyRejection("order item to another tenant order",
      "INSERT INTO order_items(org_id,order_id,line_number,product_id,quantity,unit_price) VALUES ($1,$2,1,$3,1,5)", [orgA, orderB, productA]);
    await expectForeignKeyRejection("order item to another tenant product",
      "INSERT INTO order_items(org_id,order_id,line_number,product_id,quantity,unit_price) VALUES ($1,$2,2,$3,1,5)", [orgA, orderA, productB]);

    await client.query("UPDATE products SET unit_price=12 WHERE org_id=$1 AND id=$2", [orgA, productA]);
    const price = await client.query("SELECT i.unit_price::text AS sale_price,p.unit_price::text AS current_price FROM order_items i JOIN products p ON p.org_id=i.org_id AND p.id=i.product_id WHERE i.org_id=$1 AND i.order_id=$2", [orgA, orderA]);
    assert.equal(price.rows[0].sale_price, "5.00");
    assert.equal(price.rows[0].current_price, "12.00");
    assert.equal(fkChecks.length, 4);
  } finally {
    try { await client.query("ROLLBACK"); } catch { /* the transaction may already have rolled back */ }
    client.release();
    await pool.end();
  }
});
