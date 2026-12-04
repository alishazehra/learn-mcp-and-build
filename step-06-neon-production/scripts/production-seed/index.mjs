import { Client } from "pg";

const target = {
  userName: "Syeda Alisha Zehra",
  email: "alishazehra866@gmail.com",
  organizationName: "Syeda Alisha Zehra's company",
  membershipDay: "2026-12-04",
};

const customers = [
  { id: "a0600001-0000-4000-8000-000000000001", name: "Harborview Office Supply", email: "harborview.buying@example.test", city: "Seattle" },
  { id: "a0600001-0000-4000-8000-000000000002", name: "Meridian Retail Group", email: "meridian.purchasing@example.test", city: "Austin" },
  { id: "a0600001-0000-4000-8000-000000000003", name: "Summit Home and Market", email: "summit.orders@example.test", city: "Denver" },
];

const products = [
  { id: "a0600002-0000-4000-8000-000000000001", sku: "S06-DEMO-SCN-01", name: "Handheld Barcode Scanner", price: "189.00" },
  { id: "a0600002-0000-4000-8000-000000000002", sku: "S06-DEMO-PRN-80", name: "80 mm Thermal Receipt Printer", price: "249.00" },
  { id: "a0600002-0000-4000-8000-000000000003", sku: "S06-DEMO-LBL-46", name: "4 x 6 Shipping Label Printer", price: "329.00" },
  { id: "a0600002-0000-4000-8000-000000000004", sku: "S06-DEMO-SCN-DT", name: "Desktop Document Scanner", price: "279.00" },
  { id: "a0600002-0000-4000-8000-000000000005", sku: "S06-DEMO-LBL-RL", name: "Thermal Label Rolls, Case of 12", price: "38.00" },
];

const orders = [
  {
    id: "a0600003-0000-4000-8000-000000000001",
    customerId: customers[0].id,
    lines: [
      { productId: products[0].id, quantity: 2 },
      { productId: products[4].id, quantity: 10 },
    ],
  },
  {
    id: "a0600003-0000-4000-8000-000000000002",
    customerId: customers[2].id,
    lines: [
      { productId: products[1].id, quantity: 1 },
      { productId: products[2].id, quantity: 1 },
    ],
  },
];

function dateOnly(value) {
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString().slice(0, 10);
}

async function findTargetCompany(env) {
  const match = await env.AUTH_DB.prepare(
    `SELECT member.organizationId AS organizationId, member.role AS role,
            member.createdAt AS membershipCreatedAt, organization.name AS organizationName
     FROM member
     JOIN user ON user.id = member.userId
     JOIN organization ON organization.id = member.organizationId
     WHERE lower(user.email) = lower(?1) AND lower(user.name) = lower(?2)`,
  ).bind(target.email, target.userName).all();

  const matches = match.results.filter((row) =>
    row.organizationName === target.organizationName
      && row.role.split(",").includes("admin")
      && dateOnly(row.membershipCreatedAt) === target.membershipDay,
  );
  if (matches.length !== 1) throw new Error("target_membership_not_unique");
  return matches[0].organizationId;
}

async function withTenant(env, organizationId, run) {
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [organizationId]);
    const result = await run(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

function sameMoney(value, expected) {
  return Number(value).toFixed(2) === expected;
}

async function inspectSeedRows(client, organizationId) {
  const customerRows = await client.query(
    `SELECT id, name, email, city FROM customers
     WHERE org_id = $1 AND email = ANY($2::text[])`,
    [organizationId, customers.map((row) => row.email)],
  );
  const productRows = await client.query(
    `SELECT id, sku, name, unit_price::text AS unit_price FROM products
     WHERE org_id = $1 AND sku = ANY($2::text[])`,
    [organizationId, products.map((row) => row.sku)],
  );
  const orderRows = await client.query(
    `SELECT id, customer_id, status FROM orders
     WHERE org_id = $1 AND id = ANY($2::uuid[])`,
    [organizationId, orders.map((row) => row.id)],
  );
  const lineRows = await client.query(
    `SELECT order_id, line_number, product_id, quantity, unit_price::text AS unit_price
     FROM order_items
     WHERE org_id = $1 AND order_id = ANY($2::uuid[])`,
    [organizationId, orders.map((row) => row.id)],
  );

  const customerByEmail = new Map(customerRows.rows.map((row) => [row.email, row]));
  for (const expected of customers) {
    const existing = customerByEmail.get(expected.email);
    if (existing && (existing.id !== expected.id || existing.name !== expected.name || existing.city !== expected.city)) {
      throw new Error("customer_seed_conflict");
    }
  }

  const productBySku = new Map(productRows.rows.map((row) => [row.sku, row]));
  for (const expected of products) {
    const existing = productBySku.get(expected.sku);
    if (existing && (existing.id !== expected.id || existing.name !== expected.name || !sameMoney(existing.unit_price, expected.price))) {
      throw new Error("product_seed_conflict");
    }
  }

  const orderById = new Map(orderRows.rows.map((row) => [row.id, row]));
  for (const expected of orders) {
    const existing = orderById.get(expected.id);
    if (existing && (existing.customer_id !== expected.customerId || existing.status !== "pending")) {
      throw new Error("order_seed_conflict");
    }
  }

  return {
    customerRows,
    productRows,
    orderRows,
    lineRows,
    customerByEmail,
    productBySku,
    orderById,
  };
}

async function plan(env, organizationId) {
  return withTenant(env, organizationId, async (client) => {
    const rows = await inspectSeedRows(client, organizationId);
    return {
      customers: customers.length - rows.customerRows.rowCount,
      products: products.length - rows.productRows.rowCount,
      orders: orders.length - rows.orderRows.rowCount,
      orderItems: orders.reduce((sum, order) => {
        const present = rows.lineRows.rows.filter((line) => line.order_id === order.id).length;
        return sum + order.lines.length - present;
      }, 0),
    };
  });
}

async function seed(env, organizationId) {
  return withTenant(env, organizationId, async (client) => {
    let rows = await inspectSeedRows(client, organizationId);
    let insertedCustomers = 0;
    let insertedProducts = 0;
    let insertedOrders = 0;
    let insertedItems = 0;

    for (const customer of customers) {
      const inserted = await client.query(
        `INSERT INTO customers (org_id, id, name, email, city)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING RETURNING id`,
        [organizationId, customer.id, customer.name, customer.email, customer.city],
      );
      insertedCustomers += inserted.rowCount ?? 0;
    }
    for (const product of products) {
      const inserted = await client.query(
        `INSERT INTO products (org_id, id, sku, name, unit_price)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING RETURNING id`,
        [organizationId, product.id, product.sku, product.name, product.price],
      );
      insertedProducts += inserted.rowCount ?? 0;
    }

    rows = await inspectSeedRows(client, organizationId);
    if (rows.customerRows.rowCount !== customers.length || rows.productRows.rowCount !== products.length) {
      throw new Error("customer_or_product_verification_failed");
    }

    const priceByProductId = new Map(rows.productRows.rows.map((row) => [row.id, Number(row.unit_price)]));
    for (const order of orders) {
      const inserted = await client.query(
        `INSERT INTO orders (org_id, id, customer_id, status)
         VALUES ($1, $2, $3, 'pending') ON CONFLICT DO NOTHING RETURNING id`,
        [organizationId, order.id, order.customerId],
      );
      insertedOrders += inserted.rowCount ?? 0;

      for (const [index, line] of order.lines.entries()) {
        const price = priceByProductId.get(line.productId);
        if (price === undefined) throw new Error("seed_product_missing");
        const item = await client.query(
          `INSERT INTO order_items (org_id, order_id, line_number, product_id, quantity, unit_price)
           VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING line_number`,
          [organizationId, order.id, index + 1, line.productId, line.quantity, price],
        );
        insertedItems += item.rowCount ?? 0;
      }
    }

    rows = await inspectSeedRows(client, organizationId);
    const expectedLines = orders.flatMap((order) => order.lines.map((line, index) => ({
      orderId: order.id,
      lineNumber: index + 1,
      productId: line.productId,
      quantity: line.quantity,
    })));
    const orderById = new Map(rows.orderRows.rows.map((row) => [row.id, row]));
    const lineByKey = new Map(rows.lineRows.rows.map((row) => [`${row.order_id}:${row.line_number}`, row]));
    for (const order of orders) {
      if (!orderById.has(order.id) || orderById.get(order.id).customer_id !== order.customerId) {
        throw new Error("order_verification_failed");
      }
    }
    for (const expected of expectedLines) {
      const actual = lineByKey.get(`${expected.orderId}:${expected.lineNumber}`);
      const currentPrice = priceByProductId.get(expected.productId);
      if (!actual || actual.product_id !== expected.productId || actual.quantity !== expected.quantity
        || currentPrice === undefined || !sameMoney(actual.unit_price, currentPrice.toFixed(2))) {
        throw new Error("order_item_verification_failed");
      }
    }

    return {
      inserted: {
        customers: insertedCustomers,
        products: insertedProducts,
        orders: insertedOrders,
        orderItems: insertedItems,
      },
      verified: {
        customers: rows.customerRows.rowCount,
        products: rows.productRows.rowCount,
        orders: rows.orderRows.rowCount,
        orderItems: expectedLines.length,
      },
    };
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/plan" && url.pathname !== "/seed-once") {
      return Response.json({ error: "not_found" }, { status: 404 });
    }
    if (url.pathname === "/plan" && request.method !== "GET") {
      return Response.json({ error: "method_not_allowed" }, { status: 405 });
    }
    if (url.pathname === "/seed-once" && request.method !== "POST") {
      return Response.json({ error: "method_not_allowed" }, { status: 405 });
    }

    try {
      const organizationId = await findTargetCompany(env);
      const counts = url.pathname === "/plan"
        ? { mode: "plan", wouldInsert: await plan(env, organizationId) }
        : { mode: "seeded", ...await seed(env, organizationId) };
      return Response.json({ companyIdLast4: organizationId.slice(-4), ...counts });
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error
        && typeof error.code === "string" && /^[0-9A-Z]{5}$/.test(error.code)
        ? error.code
        : undefined;
      const message = error instanceof Error && /^[a-z_]+$/.test(error.message)
        ? error.message
        : "database_operation_failed";
      console.log(JSON.stringify({ event: "seed_failure", category: message, ...(code ? { sqlState: code } : {}) }));
      return Response.json({ error: message, ...(code ? { sqlState: code } : {}) }, { status: 409 });
    }
  },
};
