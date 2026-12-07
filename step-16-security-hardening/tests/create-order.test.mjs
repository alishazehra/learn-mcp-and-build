import assert from "node:assert/strict";
import { test } from "node:test";
import { createOrderForTenant, createOrderInput } from "../src/db/create-order.ts";
import { withTenantClient } from "../src/db/index.ts";

const orgA = "org_company_a";
const orgB = "org_company_b";
const customerA = "00000000-0000-4000-8000-000000000001";
const customerB = "00000000-0000-4000-8000-000000000005";
const productA = "00000000-0000-4000-8000-000000000002";
const productB = "00000000-0000-4000-8000-000000000003";
const productC = "00000000-0000-4000-8000-000000000006";
const orderId = "00000000-0000-4000-8000-000000000004";
const eventEnvelope = { userId: "user_a", requestId: "request_a" };

function validInput(overrides = {}) {
  return createOrderInput.parse({
    customerId: customerA,
    items: [{ productId: productA, quantity: 2 }],
    ...overrides,
  });
}

class FakeClient {
  calls = [];
  connected = false;
  ended = false;
  failOnSecondLine = false;
  idempotentConflict = false;

  async connect() { this.connected = true; }
  async end() { this.ended = true; }

  async query(text, values = []) {
    const sql = String(text).replace(/\s+/g, " ").trim();
    this.calls.push({ sql, values });
    if (sql === "BEGIN" || sql.startsWith("SELECT set_config") || sql === "COMMIT" || sql === "ROLLBACK") {
      return { rows: [], rowCount: null };
    }
    if (sql.startsWith("SELECT id, name FROM customers")) {
      const rows = (values[0] === orgA && values[1] === customerA) || (values[0] === orgB && values[1] === customerB)
        ? [{ id: values[1], name: "Customer A" }]
        : [];
      return { rows, rowCount: rows.length };
    }
    if (sql.startsWith("SELECT id, unit_price FROM products")) {
      const products = new Map([
        [productA, { orgId: orgA, id: productA, unit_price: "12.34" }],
        [productB, { orgId: orgB, id: productB, unit_price: "7.50" }],
        [productC, { orgId: orgA, id: productC, unit_price: "6.75" }],
      ]);
      const rows = values[1].map((id) => products.get(id)).filter((product) => product?.orgId === values[0]);
      return { rows, rowCount: rows.length };
    }
    if (sql.startsWith("INSERT INTO orders")) {
      if (this.idempotentConflict) return { rows: [], rowCount: 0 };
      return { rows: [{ id: orderId, placed_at: "2026-12-04T12:00:00.000Z" }], rowCount: 1 };
    }
    if (sql.startsWith("SELECT id, placed_at FROM orders")) {
      return { rows: [{ id: orderId, placed_at: "2026-12-04T12:00:00.000Z" }], rowCount: 1 };
    }
    if (sql.startsWith("SELECT line_number AS")) {
      return { rows: [{ lineNumber: 1, productId: productA, quantity: 2, unitPrice: "12.34" }], rowCount: 1 };
    }
    if (sql.startsWith("INSERT INTO order_items")) {
      if (this.failOnSecondLine && values[2] === 2) throw new Error("simulated line insert failure");
      return {
        rows: [{ lineNumber: values[2], productId: values[3], quantity: values[4], unitPrice: values[5] }],
        rowCount: 1,
      };
    }
    if (sql.startsWith("INSERT INTO business_events")) return { rows: [], rowCount: 1 };
    if (sql.startsWith("SELECT COALESCE(SUM(oi.quantity * oi.unit_price)")) {
      return { rows: [{ total: "24.68" }], rowCount: 1 };
    }
    throw new Error(`Unexpected query: ${sql}`);
  }
}

test("create_order saves a tenant-scoped order and line items in the tenant transaction", async () => {
  const client = new FakeClient();
  const created = await withTenantClient(client, orgA, (transaction) =>
    createOrderForTenant(transaction, orgA, validInput(), 10_000, eventEnvelope),
  );

  assert.equal(created.order.id, orderId);
  assert.equal(created.order.customerId, customerA);
  assert.equal(created.order.status, "pending");
  assert.equal(created.items[0].unitPrice, 12.34);
  assert.equal(created.outboxEvents.length, 1);
  assert.equal(created.outboxEvents[0].name, "order.created");
  assert.deepEqual(created.outboxEvents[0].payload, { id: orderId, total: 24.68, name: "Customer A" });
  assert.equal(created.outboxEvents[0].orgId, orgA);
  assert.equal(created.outboxEvents[0].requestId, eventEnvelope.requestId);
  assert.deepEqual(client.calls.slice(0, 3).map(({ sql }) => sql), [
    "BEGIN",
    "SELECT set_config('app.tenant_id', $1, true)",
    "SELECT id, name FROM customers WHERE org_id = $1 AND id = $2 LIMIT 1",
  ]);
  assert.equal(client.calls.at(-1).sql, "COMMIT");
  assert.equal(client.connected, true);
  assert.equal(client.ended, true);
});

test("order and threshold events enter the outbox in the same transaction as the order", async () => {
  const client = new FakeClient();
  const created = await withTenantClient(client, orgA, (transaction) =>
    createOrderForTenant(transaction, orgA, validInput(), 24.68, eventEnvelope),
  );
  const eventInserts = client.calls.filter(({ sql }) => sql.startsWith("INSERT INTO business_events"));

  assert.deepEqual(created.outboxEvents.map(({ name }) => name), ["order.created", "sales.threshold_reached"]);
  assert.equal(eventInserts.length, 2);
  assert.ok(eventInserts.every(({ values }) => values[1] === orgA && values[4] === eventEnvelope.userId && values[5] === eventEnvelope.requestId));
  assert.equal(client.calls.at(-1).sql, "COMMIT");
});

test("create_order rejects invalid, duplicate or client-priced input", () => {
  assert.equal(createOrderInput.safeParse({ customerId: "bad", items: [] }).success, false);
  assert.equal(createOrderInput.safeParse({ customerId: customerA, items: [{ productId: productA, quantity: 0 }] }).success, false);
  assert.equal(createOrderInput.safeParse({ customerId: customerA, items: [{ productId: productA, quantity: 1, unitPrice: 0.01 }] }).success, false);
  assert.equal(createOrderInput.safeParse({
    customerId: customerA,
    items: [{ productId: productA, quantity: 1 }, { productId: productA, quantity: 3 }],
  }).success, false);
});

test("create_order rejects a customer or product outside the verified tenant", async () => {
  const missingCustomer = new FakeClient();
  await assert.rejects(
    createOrderForTenant(missingCustomer, orgA, validInput({ customerId: customerB }), 10_000, eventEnvelope),
    /Customer was not found in this company/,
  );
  assert.equal(missingCustomer.calls.some(({ sql }) => sql.startsWith("INSERT INTO")), false);

  const missingProduct = new FakeClient();
  await assert.rejects(
    createOrderForTenant(missingProduct, orgA, validInput({ items: [{ productId: productB, quantity: 1 }] }), 10_000, eventEnvelope),
    /products were not found in this company/,
  );
  const productLookup = missingProduct.calls.find(({ sql }) => sql.startsWith("SELECT id, unit_price FROM products"));
  assert.match(productLookup.sql, /WHERE org_id = \$1 AND id = ANY/);
  assert.equal(productLookup.values[0], orgA);
  assert.equal(missingProduct.calls.some(({ sql }) => sql.startsWith("INSERT INTO")), false);
});

test("create_order stores the database price rather than trusting a supplied price", async () => {
  const client = new FakeClient();
  await createOrderForTenant(client, orgA, validInput(), 10_000, eventEnvelope);
  const priceLookup = client.calls.find(({ sql }) => sql.startsWith("SELECT id, unit_price FROM products"));
  const lineInsert = client.calls.find(({ sql }) => sql.startsWith("INSERT INTO order_items"));
  assert.match(priceLookup.sql, /FOR SHARE/);
  assert.deepEqual(priceLookup.values, [orgA, [productA]]);
  assert.equal(lineInsert.values[5], "12.34");
  assert.equal(lineInsert.values.includes(0.01), false);
});

test("retrying a draft ID returns its saved order instead of inserting another", async () => {
  const client = new FakeClient();
  client.idempotentConflict = true;
  const created = await createOrderForTenant(client, orgA, { ...validInput(), draftId: "00000000-0000-4000-8000-000000000008" }, 10_000, eventEnvelope);
  assert.equal(created.order.id, orderId);
  assert.equal(client.calls.filter(({ sql }) => sql.startsWith("INSERT INTO orders")).length, 1);
  assert.equal(client.calls.filter(({ sql }) => sql.startsWith("INSERT INTO order_items")).length, 0);
  assert.ok(client.calls.some(({ sql }) => sql.startsWith("SELECT id, placed_at FROM orders")));
});

test("a line insert failure rolls the whole transaction back", async () => {
  const client = new FakeClient();
  client.failOnSecondLine = true;
  const input = validInput({ items: [
    { productId: productA, quantity: 1 },
    { productId: productC, quantity: 2 },
  ] });

  await assert.rejects(
    withTenantClient(client, orgA, (transaction) => createOrderForTenant(transaction, orgA, input, 10_000, eventEnvelope)),
    /simulated line insert failure/,
  );
  assert.equal(client.calls.filter(({ sql }) => sql.startsWith("INSERT INTO orders")).length, 1);
  assert.equal(client.calls.filter(({ sql }) => sql.startsWith("INSERT INTO order_items")).length, 2);
  assert.equal(client.calls.at(-1).sql, "ROLLBACK");
  assert.equal(client.calls.some(({ sql }) => sql === "COMMIT"), false);
  assert.equal(client.ended, true);
});
