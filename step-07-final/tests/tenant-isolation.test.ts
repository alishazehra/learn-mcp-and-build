import { describe, expect, it } from "vitest";
import {
  createToolHandlers,
  type CustomerRecord,
  type DetailedOrder,
  type OrderRecord,
  type ProductRecord,
  type SalesDataStore,
} from "../src/sales-tools";
import type { TenantIdentity } from "../src/tenant";

const userA: TenantIdentity = {
  userId: "user-a",
  organizationId: "company-a",
  role: "member",
};

const customers: Array<CustomerRecord & { organizationId: string }> = [
  {
    organizationId: "company-a",
    id: "10000000-0000-4000-8000-000000000001",
    name: "Alice Customer",
    email: "alice@example.test",
    city: "Austin",
    createdAt: "2026-12-01T12:00:00.000Z",
  },
  {
    organizationId: "company-b",
    id: "10000000-0000-4000-8000-000000000002",
    name: "Bob Customer",
    email: "bob@example.test",
    city: "Denver",
    createdAt: "2026-12-01T12:00:00.000Z",
  },
];

const products: Array<ProductRecord & { organizationId: string }> = [
  {
    organizationId: "company-a",
    id: "20000000-0000-4000-8000-000000000001",
    sku: "A-1",
    name: "A product",
    unitPrice: 12,
    createdAt: "2026-12-01T12:00:00.000Z",
  },
  {
    organizationId: "company-b",
    id: "20000000-0000-4000-8000-000000000002",
    sku: "B-1",
    name: "B product private",
    unitPrice: 99,
    createdAt: "2026-12-01T12:00:00.000Z",
  },
];

const orders: Array<OrderRecord & { organizationId: string }> = [
  {
    organizationId: "company-a",
    id: "30000000-0000-4000-8000-000000000001",
    customerId: customers[0].id,
    customerName: customers[0].name,
    status: "processing",
    placedAt: "2026-12-01T12:00:00.000Z",
  },
  {
    organizationId: "company-b",
    id: "30000000-0000-4000-8000-000000000002",
    customerId: customers[1].id,
    customerName: customers[1].name,
    status: "private-status",
    placedAt: "2026-12-01T12:00:00.000Z",
  },
];

const detailedOrders: Array<DetailedOrder & { organizationId: string }> = orders.map((order) => ({
  ...order,
  items: [],
  total: 0,
}));

function page<T>(rows: T[], limit: number, offset: number): T[] {
  return rows.slice(offset, offset + limit);
}

function makeStore(): SalesDataStore {
  return {
    async listCustomers(organizationId, requestPage) {
      return page(customers.filter((row) => row.organizationId === organizationId), requestPage.limit, requestPage.offset)
        .map(({ organizationId: _organizationId, ...row }) => row);
    },
    async listProducts(organizationId, requestPage) {
      return page(products.filter((row) => row.organizationId === organizationId), requestPage.limit, requestPage.offset)
        .map(({ organizationId: _organizationId, ...row }) => row);
    },
    async listOrders(organizationId, requestPage) {
      return page(orders.filter((row) => row.organizationId === organizationId), requestPage.limit, requestPage.offset)
        .map(({ organizationId: _organizationId, ...row }) => row);
    },
    async getOrder(organizationId, id) {
      const row = detailedOrders.find((item) => item.organizationId === organizationId && item.id === id);
      if (!row) return null;
      const { organizationId: _organizationId, ...order } = row;
      return order;
    },
    async getSchema() {
      return [];
    },
  };
}

describe("tenant isolation", () => {
  it("User A cannot receive User B customers, products, or orders", async () => {
    const handlers = createToolHandlers(userA, makeStore(), async () => []);
    const [customerReply, productReply, orderReply] = await Promise.all([
      handlers.listCustomers({ limit: 20, offset: 0 }),
      handlers.listProducts({ limit: 20, offset: 0 }),
      handlers.listOrders({ limit: 20, offset: 0 }),
    ]);

    const customerRows = customerReply.structuredContent?.customers as CustomerRecord[];
    const productRows = productReply.structuredContent?.products as ProductRecord[];
    const orderRows = orderReply.structuredContent?.orders as OrderRecord[];
    expect(customerRows.map((row) => row.id)).toEqual([customers[0].id]);
    expect(productRows.map((row) => row.id)).toEqual([products[0].id]);
    expect(orderRows.map((row) => row.id)).toEqual([orders[0].id]);

    const serialized = JSON.stringify([
      customerReply.structuredContent,
      productReply.structuredContent,
      orderReply.structuredContent,
    ]);
    expect(serialized).not.toContain("Bob Customer");
    expect(serialized).not.toContain("B product private");
    expect(serialized).not.toContain("private-status");
  });

  it("User A cannot fetch User B's order by guessing its UUID", async () => {
    const handlers = createToolHandlers(userA, makeStore(), async () => []);
    const reply = await handlers.getOrder(orders[1].id);

    expect(reply.isError).toBe(true);
    expect(reply.content[0].text).toContain("not found in your company");
    expect(JSON.stringify(reply)).not.toContain("private-status");
  });

  it("returns a safe error without forwarding database details", async () => {
    const store = makeStore();
    store.listCustomers = async () => {
      throw new Error("database password and stack details");
    };
    const handlers = createToolHandlers(userA, store, async () => []);
    const reply = await handlers.listCustomers({});

    expect(reply.isError).toBe(true);
    expect(reply.content[0].text).toBe("The request could not be completed. Please try again.");
    expect(JSON.stringify(reply)).not.toContain("database password");
    expect(JSON.stringify(reply)).not.toContain("stack details");
  });
});
