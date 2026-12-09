import assert from "node:assert/strict";
import { test } from "node:test";
import { withTenantClient } from "../src/db/index.ts";
import { resolveTenant } from "../src/tenant.ts";
import {
  createPurchaseOrder,
  getStockLevel,
  listProductsWithStock,
  purchaseOrderTotal,
  recordStockMovement,
  requiresManagerApproval,
} from "../src/db/inventory.ts";

const ALISHA = "org-alisha-traders";
const LAHORE = "org-lahore-distributors";
const productA = "10000000-0000-4000-8000-000000000001";
const productB = "10000000-0000-4000-8000-000000000002";

/** Emulates Neon's forced RLS: rows are visible only for the current tenant. */
function inventoryDatabase() {
  const rows = {
    products: [
      { org_id: ALISHA, id: productA, sku: "RICE-5", name: "Basmati Rice 5kg", unit_price: "12.00", reorder_point: 10 },
      { org_id: LAHORE, id: productB, sku: "FLOUR-10", name: "Flour 10kg", unit_price: "9.00", reorder_point: 10 },
    ],
    stock_movements: [
      { org_id: ALISHA, product_id: productA, quantity_delta: 20 },
      { org_id: LAHORE, product_id: productB, quantity_delta: 7 },
    ],
    suppliers: [
      { org_id: ALISHA, id: "20000000-0000-4000-8000-000000000001", name: "Pak Foods Supplier" },
      { org_id: LAHORE, id: "20000000-0000-4000-8000-000000000002", name: "Lahore Grains" },
    ],
    purchase_orders: [],
  };
  let tenant;
  return {
    rows,
    async connect() {},
    async end() {},
    async query(sql, values = []) {
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
      if (sql.startsWith("SELECT set_config('app.tenant_id'")) { tenant = values[0]; return { rows: [] }; }
      if (sql.startsWith("INSERT INTO stock_movements")) {
        const product = rows.products.find((row) => row.org_id === tenant && row.id === values[1]);
        if (!product) throw new Error("row-level security: insert for another tenant");
        rows.stock_movements.push({ org_id: tenant, product_id: values[1], quantity_delta: values[2] });
        return { rows: [{ id: "movement-new", quantityDelta: values[2], reason: values[3], createdAt: "now" }] };
      }
      if (sql.startsWith("INSERT INTO purchase_orders")) {
        const row = { org_id: tenant, id: "30000000-0000-4000-8000-000000000001", status: values[2], created_at: "now" };
        rows.purchase_orders.push(row);
        return { rows: [{ id: row.id, status: row.status, createdAt: row.created_at }] };
      }
      const table = sql.match(/FROM (products|suppliers|purchase_orders|stock_movements)\b/)?.[1];
      if (!table) return { rows: [], rowCount: 1 };
      let visible = rows[table].filter((row) => row.org_id === tenant);
      if (sql.includes("id = $2") || sql.includes("product_id = $2")) {
        visible = visible.filter((row) => (row.id ?? row.product_id) === values[1]);
      }
      if (table === "products" && sql.includes('AS "onHand"')) {
        return {
          rows: visible.map((product) => ({
            ...product,
            onHand: rows.stock_movements
              .filter((movement) => movement.org_id === tenant && movement.product_id === product.id)
              .reduce((sum, movement) => sum + movement.quantity_delta, 0),
          })),
        };
      }
      return { rows: visible };
    },
  };
}

test("Alisha Traders never sees Lahore Distributors stock, and the reverse", async () => {
  const client = inventoryDatabase();
  const alisha = await withTenantClient(client, ALISHA, (tx) => listProductsWithStock(tx, ALISHA, { limit: 20, offset: 0 }));
  assert.deepEqual(alisha.map((product) => product.name), ["Basmati Rice 5kg"]);
  assert.equal(alisha[0].onHand, 20);

  const lahore = await withTenantClient(client, LAHORE, (tx) => listProductsWithStock(tx, LAHORE, { limit: 20, offset: 0 }));
  assert.deepEqual(lahore.map((product) => product.name), ["Flour 10kg"]);
  assert.equal(lahore[0].onHand, 7);
});

test("a product ID from another company looks missing", async () => {
  const client = inventoryDatabase();
  assert.equal(await withTenantClient(client, ALISHA, (tx) => getStockLevel(tx, ALISHA, productB)), undefined);
  const own = await withTenantClient(client, ALISHA, (tx) => getStockLevel(tx, ALISHA, productA));
  assert.equal(own.name, "Basmati Rice 5kg");
});

test("a stock movement cannot be written against another company's product", async () => {
  const client = inventoryDatabase();
  await assert.rejects(
    withTenantClient(client, ALISHA, (tx) => recordStockMovement(tx, ALISHA, {
      productId: productB, quantityDelta: -1, reason: "sale", userId: "user-alisha",
    })),
    /Product was not found in this company/,
  );
  const written = await withTenantClient(client, ALISHA, (tx) => recordStockMovement(tx, ALISHA, {
    productId: productA, quantityDelta: -2, reason: "sale", userId: "user-alisha",
  }));
  assert.equal(written.quantityDelta, -2);
});

test("a purchase order cannot name another company's supplier", async () => {
  const client = inventoryDatabase();
  await assert.rejects(
    withTenantClient(client, ALISHA, (tx) => createPurchaseOrder(tx, ALISHA, {
      supplierId: "20000000-0000-4000-8000-000000000002",
      items: [{ productId: productA, quantity: 1, unitCost: 12 }],
      userId: "user-alisha", status: "approved",
    })),
    /Supplier was not found in this company/,
  );
});

test("the $500 approval threshold is inclusive on the staff side", () => {
  assert.equal(purchaseOrderTotal([{ quantity: 10, unitCost: 50 }]), 500);
  assert.equal(requiresManagerApproval(500), false);
  assert.equal(requiresManagerApproval(500.01), true);
  assert.equal(requiresManagerApproval(purchaseOrderTotal([{ quantity: 2, unitCost: 250.01 }])), true);
});

test("Stockroom manager and staff map to the server's admin and member", async () => {
  const membership = (role) => ({
    prepare() {
      return {
        bind() {
          return {
            async first() {
              return {
                orgId: ALISHA, orgName: "Alisha Traders", role,
                tier: "shared", databaseBindingName: "SHARED_DB",
              };
            },
          };
        },
      };
    },
  });
  const claims = { sub: "user-alisha", reference_id: ALISHA };
  assert.equal((await resolveTenant(claims, membership("manager"))).role, "admin");
  assert.equal((await resolveTenant(claims, membership("staff"))).role, "member");
  await assert.rejects(() => resolveTenant(claims, membership("guest")), /company_role_invalid/);
});
