import {
  foreignKey,
  check,
  date,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
  pgSchema,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

const staging = pgSchema("staging");
export const flatSales = staging.table("flat_sales", {
  organizationId: text("org_id").notNull(), saleId: text("sale_id").notNull(), orderId: text("order_id").notNull(),
  orderDate: date("order_date", { mode: "string" }).notNull(), customerName: text("customer_name").notNull(), customerEmail: text("customer_email").notNull(),
  customerCity: text("customer_city").notNull(), productName: text("product_name").notNull(), categoryName: text("category_name").notNull(),
  productSku: text("product_sku").notNull(), productPrice: text("product_price").notNull(),
  quantity: integer("quantity").notNull(), status: text("status").notNull(),
});

export const categories = pgTable("categories", {
  organizationId: text("org_id").notNull(),
  id: uuid("id").defaultRandom().notNull(),
  name: text("name").notNull(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id], name: "categories_org_id_pk" }),
  unique("categories_org_name_unique").on(table.organizationId, table.name),
  check("categories_name_nonempty", sql`length(trim(${table.name})) > 0`),
]);

export const customers = pgTable("customers", {
  organizationId: text("org_id").notNull(),
  id: uuid("id").defaultRandom().notNull(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  city: text("city").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id], name: "customers_org_id_pk" }),
  unique("customers_org_email_unique").on(table.organizationId, table.email),
  check("customers_name_nonempty", sql`length(trim(${table.name})) > 0`),
  check("customers_email_nonempty", sql`length(trim(${table.email})) > 3`),
  check("customers_city_nonempty", sql`length(trim(${table.city})) > 0`),
]);

export const products = pgTable("products", {
  organizationId: text("org_id").notNull(),
  id: uuid("id").defaultRandom().notNull(),
  sku: text("sku").notNull(),
  name: text("name").notNull(),
  categoryId: uuid("category_id").notNull(),
  unitPrice: numeric("unit_price", { precision: 12, scale: 2, mode: "number" }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id], name: "products_org_id_pk" }),
  unique("products_org_sku_unique").on(table.organizationId, table.sku),
  foreignKey({
    columns: [table.organizationId, table.categoryId],
    foreignColumns: [categories.organizationId, categories.id],
    name: "products_category_org_fk",
  }).onDelete("restrict"),
  check("products_price_nonnegative", sql`${table.unitPrice} >= 0`),
  check("products_name_nonempty", sql`length(trim(${table.name})) > 0`),
]);

export const orders = pgTable("orders", {
  organizationId: text("org_id").notNull(),
  id: uuid("id").defaultRandom().notNull(),
  customerId: uuid("customer_id").notNull(),
  status: text("status").notNull(),
  placedAt: timestamp("placed_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id], name: "orders_org_id_pk" }),
  unique("orders_org_id_unique").on(table.organizationId, table.id),
  foreignKey({
    columns: [table.organizationId, table.customerId],
    foreignColumns: [customers.organizationId, customers.id],
    name: "orders_customer_org_fk",
  }).onDelete("restrict"),
  check("orders_status_valid", sql`${table.status} IN ('pending','processing','shipped','completed','paid','cancelled')`),
]);

export const orderItems = pgTable("order_items", {
  organizationId: text("org_id").notNull(),
  orderId: uuid("order_id").notNull(),
  lineNumber: integer("line_number").notNull(),
  productId: uuid("product_id").notNull(),
  quantity: integer("quantity").notNull(),
  // Preserve the price at the time of sale even if the catalog price changes.
  unitPrice: numeric("unit_price", { precision: 12, scale: 2, mode: "number" }).notNull(),
}, (table) => [
  primaryKey({
    columns: [table.organizationId, table.orderId, table.lineNumber],
    name: "order_items_org_order_line_pk",
  }),
  unique("order_items_org_order_line_unique").on(table.organizationId, table.orderId, table.lineNumber),
  foreignKey({
    columns: [table.organizationId, table.orderId],
    foreignColumns: [orders.organizationId, orders.id],
    name: "order_items_order_org_fk",
  }).onDelete("cascade"),
  foreignKey({
    columns: [table.organizationId, table.productId],
    foreignColumns: [products.organizationId, products.id],
    name: "order_items_product_org_fk",
  }).onDelete("restrict"),
  check("order_items_line_positive", sql`${table.lineNumber} > 0`),
  check("order_items_quantity_positive", sql`${table.quantity} > 0`),
  check("order_items_price_nonnegative", sql`${table.unitPrice} >= 0`),
]);
