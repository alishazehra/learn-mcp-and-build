import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { Client } from "pg";
import { createOrderForTenant, createOrderInput } from "../src/db/create-order.ts";
import { buildListOrdersQuery, buildSalesSummaryQuery } from "../src/db/sales-queries.ts";

const tableNames = ["customers", "products", "orders", "order_items", "policy_documents", "policy_passages", "reports"];

function localValue(name) {
  if (process.env[name]) return process.env[name];
  if (!existsSync(".dev.vars")) return undefined;
  const line = readFileSync(".dev.vars", "utf8").split(/\r?\n/).find((entry) => entry.startsWith(`${name}=`));
  return line?.slice(name.length + 1).trim().replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, (_, a, b) => a ?? b);
}

test("development Neon enforces forced tenant RLS and clears pooled transaction context", async (t) => {
  const ownerUrl = process.env.STEP_16_DEV_RLS_OWNER_DATABASE_URL ??
    localValue("STEP_16_DEV_SHARED_DATABASE_URL");
  const connectorUrl = process.env.STEP_16_DEV_RLS_CONNECTOR_DATABASE_URL ??
    localValue("STEP_16_DEV_CONNECTOR_DATABASE_URL");
  const expectedHost = process.env.STEP_16_DEV_RLS_TEST_HOST ??
    localValue("STEP_16_DEV_NEON_HOST");
  if (!ownerUrl || !connectorUrl || !expectedHost || expectedHost.startsWith("replace-with-") || new URL(ownerUrl).hostname === "HOST") {
    t.skip("Set the Step 16 development branch and owner/connector URLs in ignored .dev.vars to run RLS integration checks.");
    return;
  }
  assert.equal(new URL(ownerUrl).hostname, expectedHost, "test is restricted to the configured Step 16 development endpoint");
  assert.equal(new URL(connectorUrl).hostname, expectedHost, "connector must target the same Step 16 development endpoint");

  const owner = new Client({ connectionString: ownerUrl });
  const connector = new Client({ connectionString: connectorUrl });
  const suffix = randomUUID();
  const orgA = `rls_test_a_${suffix}`;
  const orgB = `rls_test_b_${suffix}`;
  const customerA = randomUUID();
  const customerB = randomUUID();
  const productA = randomUUID();
  const productB = randomUUID();
  const orderA = randomUUID();
  const orderB = randomUUID();
  const vector = `[${Array.from({ length: 1024 }, (_, index) => index === 0 ? 1 : 0).join(",")}]`;
  let ownerConnected = false;
  let connectorConnected = false;
  let connectorTransaction = false;

  async function setTenant(client, tenantId) {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
  }

  async function countsByTable(client) {
    const counts = {};
    for (const table of tableNames) {
      const { rows } = await client.query(`SELECT count(*)::int AS count FROM public.${table}`);
      counts[table] = rows[0].count;
    }
    return counts;
  }

  async function assertWriteDenied(sql, values) {
    await connector.query("SAVEPOINT rls_write_check");
    let failure;
    try {
      await connector.query(sql, values);
    } catch (error) {
      failure = error;
    }
    assert.equal(failure?.code, "42501", "cross-tenant write must fail its RLS WITH CHECK policy");
    await connector.query("ROLLBACK TO SAVEPOINT rls_write_check");
    await connector.query("RELEASE SAVEPOINT rls_write_check");
  }

  async function assertBusinessToolMatrix(tenant, own, other) {
    // list_customers and list_products
    const customerList = await connector.query(
      `SELECT id, name FROM customers WHERE org_id = $1 ORDER BY name, id LIMIT 100`,
      [tenant],
    );
    assert.deepEqual(customerList.rows.map((row) => row.id), [own.customer]);
    assert.ok(customerList.rows.every((row) => row.name !== other.customerName));
    const productList = await connector.query(
      `SELECT id, name FROM products WHERE org_id = $1 ORDER BY name, id LIMIT 100`,
      [tenant],
    );
    assert.deepEqual(productList.rows.map((row) => row.id), [own.product]);
    assert.ok(productList.rows.every((row) => row.name !== other.productName));

    const semanticProducts = await connector.query(
      `SELECT id FROM products WHERE org_id = $1 AND description_embedding IS NOT NULL
       ORDER BY description_embedding <=> $2::vector LIMIT 5`,
      [tenant, vector],
    );
    assert.deepEqual(semanticProducts.rows.map((row) => row.id), [own.product], "semantic product search must remain tenant-scoped");
    const policySearch = await connector.query(
      `SELECT passages.content FROM policy_passages AS passages
       JOIN policy_documents AS documents ON documents.org_id = passages.org_id AND documents.id = passages.document_id
       WHERE passages.org_id = $1 AND documents.org_id = $1
       ORDER BY passages.embedding <=> $2::vector LIMIT 5`,
      [tenant, vector],
    );
    assert.deepEqual(policySearch.rows.map((row) => row.content), [own.policy]);

    // list_orders and all get_sales_summary groupings use the same builders as the Worker.
    const orderQuery = buildListOrdersQuery(tenant, { limit: 100 });
    const orderList = await connector.query(orderQuery.text, orderQuery.values);
    assert.deepEqual(orderList.rows.map((row) => row.id), [own.order]);
    for (const groupBy of ["month", "product", "customer"]) {
      const query = buildSalesSummaryQuery(tenant, { groupBy });
      const summary = await connector.query(query.text, query.values);
      if (groupBy === "month") {
        assert.equal(summary.rows.length, 1);
      } else {
        assert.deepEqual(summary.rows.map((row) => row.entityId), [groupBy === "product" ? own.product : own.customer]);
      }
      assert.ok(summary.rows.every((row) => row.entityName !== other.customerName && row.entityName !== other.productName));
    }

    // create_order must give the same not-found response for another tenant's customer/product.
    await assert.rejects(
      createOrderForTenant(connector, tenant, createOrderInput.parse({
        customerId: other.customer,
        items: [{ productId: own.product, quantity: 1 }],
      }), 10_000, { userId: `user-${suffix}`, requestId: `request-${suffix}-a` }),
      /Customer was not found in this company/,
    );
    await assert.rejects(
      createOrderForTenant(connector, tenant, createOrderInput.parse({
        customerId: own.customer,
        items: [{ productId: other.product, quantity: 1 }],
      }), 10_000, { userId: `user-${suffix}`, requestId: `request-${suffix}-b` }),
      /products were not found in this company/,
    );

    // get_order must return no row for the other company's order, matching a missing order.
    const getOrder = async (id) => connector.query(
      `SELECT o.id, o.customer_id AS "customerId", c.name AS "customerName", o.status, o.placed_at AS "placedAt"
       FROM orders o JOIN customers c ON c.org_id = o.org_id AND c.id = o.customer_id
       WHERE o.org_id = $1 AND o.id = $2 LIMIT 1`,
      [tenant, id],
    );
    assert.equal((await getOrder(own.order)).rowCount, 1);
    assert.equal((await getOrder(other.order)).rowCount, 0);

    // get_schema returns shared structure only, never tenant business rows.
    const schema = await connector.query(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = ANY($1::text[])
       ORDER BY table_name, ordinal_position`,
      [tableNames],
    );
    assert.ok(schema.rows.length > 0);
    assert.ok(schema.rows.every((row) => !String(row.column_name).includes(suffix)));
  }

  try {
    await owner.connect();
    ownerConnected = true;
    await connector.connect();
    connectorConnected = true;

    const tableSecurity = await owner.query(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = ANY($1::text[]) ORDER BY c.relname`,
      [tableNames],
    );
    assert.deepEqual(tableSecurity.rows.map((row) => row.relname), [...tableNames].sort());
    for (const table of tableSecurity.rows) {
      assert.equal(table.relrowsecurity, true, `${table.relname} must have RLS enabled`);
      assert.equal(table.relforcerowsecurity, true, `${table.relname} must force RLS`);
    }

    const policies = await owner.query(
      `SELECT tablename, roles, cmd, qual, with_check FROM pg_policies
       WHERE schemaname = 'public' AND tablename = ANY($1::text[]) ORDER BY tablename`,
      [tableNames],
    );
    assert.equal(policies.rows.length, 7);
    for (const policy of policies.rows) {
      assert.ok(policy.roles === "{public}" || (Array.isArray(policy.roles) && policy.roles.length === 1 && policy.roles[0] === "public"),
        `${policy.tablename} policy must apply to every role`);
      assert.equal(policy.cmd, "ALL");
      assert.match(policy.qual, /org_id = current_setting\('app\.tenant_id'(?:::text)?, true\)/);
      assert.match(policy.with_check, /org_id = current_setting\('app\.tenant_id'(?:::text)?, true\)/);
    }

    // Plant the permissive policy inside a database transaction; catalog validation must reject it.
    await owner.query("BEGIN");
    try {
      await owner.query("ALTER POLICY tenant_isolation_customers ON public.customers WITH CHECK (true)");
      const planted = await owner.query(
        "SELECT with_check FROM pg_policies WHERE schemaname = 'public' AND tablename = 'customers' AND policyname = 'tenant_isolation_customers'",
      );
      assert.equal(planted.rows.length, 1);
      assert.doesNotMatch(planted.rows[0].with_check, /org_id\s*=\s*current_setting/,
        "the policy matrix must identify the planted WITH CHECK TRUE bug");
    } finally {
      await owner.query("ROLLBACK");
    }
    const restoredPolicy = await owner.query(
      "SELECT with_check FROM pg_policies WHERE schemaname = 'public' AND tablename = 'customers' AND policyname = 'tenant_isolation_customers'",
    );
    assert.match(restoredPolicy.rows[0].with_check, /org_id = current_setting\('app\.tenant_id'(?:::text)?, true\)/,
      "the transaction rollback must restore the secure policy");

    const unsafeFunctions = await owner.query(
      `SELECT count(*)::int AS count FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.prosecdef
         AND has_function_privilege('stockroom_connector', p.oid, 'EXECUTE')`,
    );
    assert.equal(unsafeFunctions.rows[0].count, 0, "connector must not execute public SECURITY DEFINER functions");
    const views = await owner.query(
      `SELECT c.relname, has_table_privilege('stockroom_connector', c.oid, 'SELECT') AS can_select
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm')`,
    );
    assert.ok(views.rows.every((view) => view.can_select === false), "connector must not read public views or materialized views");
    const truncate = await owner.query(
      `SELECT c.relname, has_table_privilege('stockroom_connector', c.oid, 'TRUNCATE') AS can_truncate
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])`,
      [tableNames],
    );
    assert.ok(truncate.rows.every((table) => table.can_truncate === false), "connector must not truncate business tables");

    await owner.query("BEGIN");
    await setTenant(owner, orgA);
    await owner.query("INSERT INTO customers (org_id, id, name, email, city) VALUES ($1, $2, 'Fixture A', $3, 'A')", [orgA, customerA, `${suffix}-a@example.test`]);
    await owner.query("INSERT INTO products (org_id, id, sku, name, description, description_embedding, unit_price) VALUES ($1, $2, $3, 'Fixture A', 'A tenant product', $4::vector, 10.25)", [orgA, productA, `A-${suffix}`, vector]);
    await owner.query("INSERT INTO orders (org_id, id, customer_id, status) VALUES ($1, $2, $3, 'pending')", [orgA, orderA, customerA]);
    await owner.query("INSERT INTO order_items (org_id, order_id, line_number, product_id, quantity, unit_price) VALUES ($1, $2, 1, $3, 1, 10.25)", [orgA, orderA, productA]);
    const docA = await owner.query("INSERT INTO policy_documents (org_id, name) VALUES ($1, $2) RETURNING id", [orgA, `Policy A ${suffix}`]);
    await owner.query("INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $2, 1, $3, $4::vector)", [orgA, docA.rows[0].id, `A policy ${suffix}`, vector]);
    const reportA = randomUUID();
    await owner.query("INSERT INTO reports (org_id, run_id, starter_user_id, status, period_start, period_end) VALUES ($1, $2, $3, 'queued', now() - interval '1 year', now())", [orgA, reportA, `starter-${suffix}-a`]);
    await setTenant(owner, orgB);
    await owner.query("INSERT INTO customers (org_id, id, name, email, city) VALUES ($1, $2, 'Fixture B', $3, 'B')", [orgB, customerB, `${suffix}-b@example.test`]);
    await owner.query("INSERT INTO products (org_id, id, sku, name, description, description_embedding, unit_price) VALUES ($1, $2, $3, 'Fixture B', 'B tenant product', $4::vector, 20.50)", [orgB, productB, `B-${suffix}`, vector]);
    await owner.query("INSERT INTO orders (org_id, id, customer_id, status) VALUES ($1, $2, $3, 'pending')", [orgB, orderB, customerB]);
    await owner.query("INSERT INTO order_items (org_id, order_id, line_number, product_id, quantity, unit_price) VALUES ($1, $2, 1, $3, 1, 20.50)", [orgB, orderB, productB]);
    const docB = await owner.query("INSERT INTO policy_documents (org_id, name) VALUES ($1, $2) RETURNING id", [orgB, `Policy B ${suffix}`]);
    await owner.query("INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $2, 1, $3, $4::vector)", [orgB, docB.rows[0].id, `B policy ${suffix}`, vector]);
    const reportB = randomUUID();
    await owner.query("INSERT INTO reports (org_id, run_id, starter_user_id, status, period_start, period_end) VALUES ($1, $2, $3, 'queued', now() - interval '1 year', now())", [orgB, reportB, `starter-${suffix}-b`]);
    await owner.query("COMMIT");

    const noContextCounts = await countsByTable(connector);
    assert.deepEqual(noContextCounts, { customers: 0, products: 0, orders: 0, order_items: 0, policy_documents: 0, policy_passages: 0, reports: 0 }, "unset tenant context must fail closed");

    await connector.query("BEGIN");
    connectorTransaction = true;
    await setTenant(connector, orgA);
    assert.deepEqual(await countsByTable(connector), { customers: 1, products: 1, orders: 1, order_items: 1, policy_documents: 1, policy_passages: 1, reports: 1 });
    await assertBusinessToolMatrix(
      orgA,
      { customer: customerA, product: productA, order: orderA, policy: `A policy ${suffix}` },
      { customer: customerB, customerName: "Fixture B", product: productB, productName: "Fixture B", order: orderB, policy: `B policy ${suffix}` },
    );
    const crossTenantReads = await Promise.all([
      connector.query("SELECT id FROM customers WHERE id = $1", [customerB]),
      connector.query("SELECT id FROM products WHERE id = $1", [productB]),
      connector.query("SELECT id FROM orders WHERE id = $1", [orderB]),
      connector.query("SELECT order_id FROM order_items WHERE order_id = $1", [orderB]),
      connector.query("SELECT id FROM policy_documents WHERE org_id = $1", [orgB]),
      connector.query("SELECT document_id FROM policy_passages WHERE org_id = $1", [orgB]),
      connector.query("SELECT run_id FROM reports WHERE run_id = $1", [reportB]),
    ]);
    assert.ok(crossTenantReads.every(({ rowCount }) => rowCount === 0), "tenant A must not read tenant B rows from any business table");

    await assertWriteDenied(
      "UPDATE customers SET org_id = $1 WHERE org_id = $2 AND id = $3",
      [orgB, orgA, customerA],
    );
    await assertWriteDenied(
      "INSERT INTO customers (org_id, id, name, email, city) VALUES ($1, $2, 'Blocked', $3, 'B')",
      [orgB, randomUUID(), `${suffix}-blocked@example.test`],
    );
    await assertWriteDenied(
      "INSERT INTO products (org_id, id, sku, name, unit_price) VALUES ($1, $2, $3, 'Blocked', 1)",
      [orgB, randomUUID(), `BLOCK-${suffix}`],
    );
    await assertWriteDenied(
      "INSERT INTO orders (org_id, id, customer_id, status) VALUES ($1, $2, $3, 'pending')",
      [orgB, randomUUID(), customerB],
    );
    await assertWriteDenied(
      "INSERT INTO order_items (org_id, order_id, line_number, product_id, quantity, unit_price) VALUES ($1, $2, 2, $3, 1, 1)",
      [orgB, orderB, productB],
    );
    await connector.query("COMMIT");
    connectorTransaction = false;

    const afterA = await connector.query("SELECT current_setting('app.tenant_id', true) AS tenant_id");
    assert.ok(!afterA.rows[0].tenant_id || afterA.rows[0].tenant_id === "", "tenant A context must not survive commit on a reused connection");
    await connector.query("BEGIN");
    connectorTransaction = true;
    await setTenant(connector, orgB);
    assert.deepEqual(await countsByTable(connector), { customers: 1, products: 1, orders: 1, order_items: 1, policy_documents: 1, policy_passages: 1, reports: 1 });
    await assertBusinessToolMatrix(
      orgB,
      { customer: customerB, product: productB, order: orderB, policy: `B policy ${suffix}` },
      { customer: customerA, customerName: "Fixture A", product: productA, productName: "Fixture A", order: orderA, policy: `A policy ${suffix}` },
    );
    await connector.query("COMMIT");
    connectorTransaction = false;
    const afterB = await connector.query("SELECT current_setting('app.tenant_id', true) AS tenant_id");
    assert.ok(!afterB.rows[0].tenant_id || afterB.rows[0].tenant_id === "", "tenant B context must not survive commit on a reused connection");
    assert.deepEqual(await countsByTable(connector), { customers: 0, products: 0, orders: 0, order_items: 0, policy_documents: 0, policy_passages: 0, reports: 0 });
  } catch (error) {
    if (error?.code === "28P01" && /stockroom_connector/i.test(String(error.message))) {
      t.skip("BLOCKED: credentials for stockroom_connector on the verified development endpoint were rejected; no fixtures were written.");
      return;
    }
    throw error;
  } finally {
    if (connectorConnected) {
      if (connectorTransaction) await connector.query("ROLLBACK").catch(() => undefined);
      await connector.end().catch(() => undefined);
    }
    if (ownerConnected) {
      let cleanupFailed = false;
      try {
        await owner.query("BEGIN");
        for (const organizationId of [orgA, orgB]) {
          await setTenant(owner, organizationId);
          await owner.query("DELETE FROM reports WHERE org_id = $1", [organizationId]);
          await owner.query("DELETE FROM order_items WHERE org_id = $1", [organizationId]);
          await owner.query("DELETE FROM orders WHERE org_id = $1", [organizationId]);
          await owner.query("DELETE FROM customers WHERE org_id = $1", [organizationId]);
          await owner.query("DELETE FROM policy_passages WHERE org_id = $1", [organizationId]);
          await owner.query("DELETE FROM policy_documents WHERE org_id = $1", [organizationId]);
          await owner.query("DELETE FROM products WHERE org_id = $1", [organizationId]);
        }
        await owner.query("COMMIT");
      } catch {
        cleanupFailed = true;
        await owner.query("ROLLBACK").catch(() => undefined);
      } finally {
        await owner.end().catch(() => undefined);
      }
      if (cleanupFailed) throw new Error("Development RLS fixture cleanup failed.");
    }
  }
});
