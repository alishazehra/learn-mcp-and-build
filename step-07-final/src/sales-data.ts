import { neon } from "@neondatabase/serverless";
import { and, asc, eq } from "drizzle-orm";
import { createDatabase } from "./db";
import { customers, orderItems, orders, products } from "./db/schema";
import type { SalesDataStore } from "./sales-tools";

const salesTableNames = ["customers", "products", "orders", "order_items"] as const;
export type SalesTableName = typeof salesTableNames[number];
export type Page = { limit: number; offset: number };

type SchemaColumn = {
  table_name: string;
  column_name: string;
  data_type: string;
  is_nullable: "YES" | "NO";
  constraint_types: string | null;
  references_table: string | null;
};

export function isSalesTableName(value: string): value is SalesTableName {
  return salesTableNames.includes(value as SalesTableName);
}

export function createSalesData(databaseUrl: string): SalesDataStore {
  const db = createDatabase(databaseUrl);
  const schemaQuery = neon(databaseUrl);

  return {
    async listCustomers(organizationId, page) {
      const rows = await db
        .select({
          id: customers.id,
          name: customers.name,
          email: customers.email,
          city: customers.city,
          createdAt: customers.createdAt,
        })
        .from(customers)
        .where(eq(customers.organizationId, organizationId))
        .orderBy(asc(customers.name), asc(customers.id))
        .limit(page.limit)
        .offset(page.offset);

      return rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
    },

    async listProducts(organizationId, page) {
      const rows = await db
        .select({
          id: products.id,
          sku: products.sku,
          name: products.name,
          unitPrice: products.unitPrice,
          createdAt: products.createdAt,
        })
        .from(products)
        .where(eq(products.organizationId, organizationId))
        .orderBy(asc(products.name), asc(products.id))
        .limit(page.limit)
        .offset(page.offset);

      return rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
    },

    async listOrders(organizationId, page) {
      const rows = await db
        .select({
          id: orders.id,
          customerId: orders.customerId,
          customerName: customers.name,
          status: orders.status,
          placedAt: orders.placedAt,
        })
        .from(orders)
        .innerJoin(
          customers,
          and(
            eq(orders.organizationId, customers.organizationId),
            eq(orders.customerId, customers.id),
          ),
        )
        .where(eq(orders.organizationId, organizationId))
        .orderBy(asc(orders.placedAt), asc(orders.id))
        .limit(page.limit)
        .offset(page.offset);

      return rows.map((row) => ({ ...row, placedAt: row.placedAt.toISOString() }));
    },

    async getOrder(organizationId, id) {
      const [order] = await db
        .select({
          id: orders.id,
          customerId: orders.customerId,
          customerName: customers.name,
          status: orders.status,
          placedAt: orders.placedAt,
        })
        .from(orders)
        .innerJoin(
          customers,
          and(
            eq(orders.organizationId, customers.organizationId),
            eq(orders.customerId, customers.id),
          ),
        )
        .where(and(eq(orders.organizationId, organizationId), eq(orders.id, id)))
        .limit(1);

      if (!order) return null;

      const items = await db
        .select({
          lineNumber: orderItems.lineNumber,
          productId: products.id,
          sku: products.sku,
          productName: products.name,
          quantity: orderItems.quantity,
          unitPrice: orderItems.unitPrice,
        })
        .from(orderItems)
        .innerJoin(
          products,
          and(
            eq(orderItems.organizationId, products.organizationId),
            eq(orderItems.productId, products.id),
          ),
        )
        .where(
          and(
            eq(orderItems.organizationId, organizationId),
            eq(orderItems.orderId, id),
          ),
        )
        .orderBy(asc(orderItems.lineNumber));

      const total = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
      return {
        ...order,
        placedAt: order.placedAt.toISOString(),
        items,
        total: Number(total.toFixed(2)),
      };
    },

    async getSchema(table) {
      const filter = table === undefined ? "" : "AND c.table_name = $1";
      const parameters = table === undefined ? [] : [table];
      return await schemaQuery.query(
        `SELECT c.table_name, c.column_name, c.data_type, c.is_nullable,
                string_agg(DISTINCT tc.constraint_type, ', ' ORDER BY tc.constraint_type) AS constraint_types,
                min(ccu.table_name) FILTER (WHERE tc.constraint_type = 'FOREIGN KEY') AS references_table
         FROM information_schema.columns AS c
         LEFT JOIN information_schema.key_column_usage AS kcu
           ON kcu.table_schema = c.table_schema
          AND kcu.table_name = c.table_name
          AND kcu.column_name = c.column_name
         LEFT JOIN information_schema.table_constraints AS tc
           ON tc.constraint_schema = kcu.constraint_schema
          AND tc.constraint_name = kcu.constraint_name
          AND tc.table_name = kcu.table_name
          AND tc.constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY', 'UNIQUE')
         LEFT JOIN information_schema.constraint_column_usage AS ccu
           ON ccu.constraint_schema = tc.constraint_schema
          AND ccu.constraint_name = tc.constraint_name
          AND tc.constraint_type = 'FOREIGN KEY'
         WHERE c.table_schema = 'public'
           AND c.table_name IN ('customers', 'products', 'orders', 'order_items')
           ${filter}
         GROUP BY c.table_name, c.column_name, c.data_type, c.is_nullable, c.ordinal_position
         ORDER BY c.table_name, c.ordinal_position`,
        parameters,
      ) as SchemaColumn[];
    },
  };
}
