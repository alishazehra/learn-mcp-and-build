import { and, count, eq } from "drizzle-orm";
import { createDatabase } from "./db";
import { customers, orderItems, orders, products } from "./db/schema";

const demoCustomerIds = [
  "40000000-0000-4000-8000-000000000001",
  "40000000-0000-4000-8000-000000000002",
] as const;
const demoProductIds = [
  "50000000-0000-4000-8000-000000000001",
  "50000000-0000-4000-8000-000000000002",
] as const;
const demoOrderId = "60000000-0000-4000-8000-000000000001";
const demoSkuPrefix = "DEMO-";

export type DemoSeedResult = {
  seeded: boolean;
  customers: number;
  products: number;
  orders: number;
  sampleOrderId: string | null;
};

export async function seedDemoData(databaseUrl: string, organizationId: string): Promise<DemoSeedResult> {
  const db = createDatabase(databaseUrl);
  const [customerTotal, productTotal, orderTotal] = await Promise.all([
    db.select({ total: count() }).from(customers).where(eq(customers.organizationId, organizationId)),
    db.select({ total: count() }).from(products).where(eq(products.organizationId, organizationId)),
    db.select({ total: count() }).from(orders).where(eq(orders.organizationId, organizationId)),
  ]);
  const hasAnySalesRows =
    customerTotal[0].total + productTotal[0].total + orderTotal[0].total > 0;
  const [demoMarker] = await db
    .select({ id: customers.id })
    .from(customers)
    .where(and(
      eq(customers.organizationId, organizationId),
      eq(customers.id, demoCustomerIds[0]),
    ))
    .limit(1);
  const shouldSeed = !hasAnySalesRows || Boolean(demoMarker);

  if (shouldSeed) {
    await db.insert(customers).values([
      {
        organizationId,
        id: demoCustomerIds[0],
        name: "Avery Market",
        email: "avery.market@example.test",
        city: "Austin",
      },
      {
        organizationId,
        id: demoCustomerIds[1],
        name: "Juniper Supply",
        email: "orders@juniper.example.test",
        city: "Madison",
      },
    ]).onConflictDoNothing();

    await db.insert(products).values([
      {
        organizationId,
        id: demoProductIds[0],
        sku: `${demoSkuPrefix}GRINDER`,
        name: "Northstar Coffee Grinder",
        unitPrice: 79.5,
      },
      {
        organizationId,
        id: demoProductIds[1],
        sku: `${demoSkuPrefix}KETTLE`,
        name: "Cedar Pour-Over Kettle",
        unitPrice: 54,
      },
    ]).onConflictDoNothing();

    await db.insert(orders).values({
      organizationId,
      id: demoOrderId,
      customerId: demoCustomerIds[0],
      status: "processing",
    }).onConflictDoNothing();

    await db.insert(orderItems).values({
      organizationId,
      orderId: demoOrderId,
      lineNumber: 1,
      productId: demoProductIds[0],
      quantity: 2,
      unitPrice: 79.5,
    }).onConflictDoNothing();
  }

  const [customersAfter, productsAfter, ordersAfter, [sampleOrder]] = await Promise.all([
    db.select({ total: count() }).from(customers).where(eq(customers.organizationId, organizationId)),
    db.select({ total: count() }).from(products).where(eq(products.organizationId, organizationId)),
    db.select({ total: count() }).from(orders).where(eq(orders.organizationId, organizationId)),
    db.select({ id: orders.id })
      .from(orders)
      .where(eq(orders.organizationId, organizationId))
      .orderBy(orders.placedAt, orders.id)
      .limit(1),
  ]);

  return {
    seeded: shouldSeed,
    customers: customersAfter[0].total,
    products: productsAfter[0].total,
    orders: ordersAfter[0].total,
    sampleOrderId: sampleOrder?.id ?? null,
  };
}
