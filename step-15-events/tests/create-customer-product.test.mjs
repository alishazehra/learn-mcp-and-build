import assert from "node:assert/strict";
import { test } from "node:test";
import { withTenantClient } from "../src/db/index.ts";
import { createCustomerForTenant, createCustomerInput } from "../src/db/create-customer.ts";
import { createProductForTenant, createProductInput } from "../src/db/create-product.ts";

const orgA = "org_company_a";
const orgB = "org_company_b";

class TenantInsertClient {
  activeTenant;
  queries = [];
  customers = [];
  products = [];

  async connect() {}
  async end() {}

  async query(text, values = []) {
    const sql = String(text).replace(/\s+/g, " ").trim();
    this.queries.push({ sql, values });
    if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: null };
    if (sql.startsWith("SELECT set_config('app.tenant_id'")) {
      this.activeTenant = values[0];
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith("INSERT INTO customers")) {
      if (values[0] !== this.activeTenant) throw Object.assign(new Error("RLS rejected tenant mismatch"), { code: "42501" });
      const row = { id: "customer-a", orgId: values[0], name: values[1], email: values[2], city: values[3], createdAt: "now" };
      this.customers.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (sql.startsWith("INSERT INTO products")) {
      if (values[0] !== this.activeTenant) throw Object.assign(new Error("RLS rejected tenant mismatch"), { code: "42501" });
      const row = { id: "product-a", orgId: values[0], sku: values[1], name: values[2], description: values[3], unitPrice: values[4], createdAt: "now" };
      this.products.push(row);
      return { rows: [row], rowCount: 1 };
    }
    throw new Error(`Unexpected query: ${sql}`);
  }
}

test("customer and product creation inserts only into the resolved active tenant", async () => {
  const client = new TenantInsertClient();
  const result = await withTenantClient(client, orgA, async (transaction) => ({
    customer: await createCustomerForTenant(transaction, orgA, createCustomerInput.parse({
      name: "Company A customer", email: "a@example.test", city: "Lahore",
    })),
    product: await createProductForTenant(transaction, orgA, createProductInput.parse({
      name: "Company A product", sku: "A-100", description: "A product made for testing tenant-safe search.", unitPrice: 12.5,
    }), Array(1024).fill(0.001)),
  }));

  assert.equal(result.customer.orgId, orgA);
  assert.equal(result.product.orgId, orgA);
  assert.deepEqual(client.customers.map((row) => row.orgId), [orgA]);
  assert.deepEqual(client.products.map((row) => row.orgId), [orgA]);
  assert.ok(client.queries.filter(({ sql }) => sql.startsWith("INSERT INTO customers") || sql.startsWith("INSERT INTO products"))
    .every(({ values }) => values[0] === orgA));
  assert.equal(client.customers.some((row) => row.orgId === orgB), false);
  assert.equal(client.products.some((row) => row.orgId === orgB), false);
  assert.match(client.queries.find(({ sql }) => sql.startsWith("INSERT INTO customers")).sql, /VALUES \(\$1, \$2, \$3, \$4\)/);
  assert.match(client.queries.find(({ sql }) => sql.startsWith("INSERT INTO products")).sql, /VALUES \(\$1, \$2, \$3, \$4, \$5, \$6::vector\)/);
});

test("customer and product inputs reject orgId overrides and invalid values", () => {
  const customer = { name: "Customer", email: "person@example.test", city: "Lahore" };
  const product = { name: "Product", sku: "P-1", description: "A searchable product description.", unitPrice: 1.25 };
  assert.equal(createCustomerInput.safeParse(customer).success, true);
  assert.equal(createProductInput.safeParse(product).success, true);
  assert.equal(createCustomerInput.safeParse({ ...customer, orgId: orgB }).success, false);
  assert.equal(createProductInput.safeParse({ ...product, orgId: orgB }).success, false);
  assert.equal(createCustomerInput.safeParse({ ...customer, email: "bad" }).success, false);
  assert.equal(createProductInput.safeParse({ ...product, unitPrice: 1.259 }).success, false);
});
