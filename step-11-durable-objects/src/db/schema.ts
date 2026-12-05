import {
  customType,
  foreignKey,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

const vector1024 = customType<{ data: number[]; driverData: string }>({
  dataType: () => "vector(1024)",
  toDriver: (value) => `[${value.join(",")}]`,
  fromDriver: (value) => value.slice(1, -1).split(",").map(Number),
});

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
]);

export const products = pgTable("products", {
  organizationId: text("org_id").notNull(),
  id: uuid("id").defaultRandom().notNull(),
  sku: text("sku").notNull(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  descriptionEmbedding: vector1024("description_embedding"),
  unitPrice: numeric("unit_price", { precision: 12, scale: 2, mode: "number" }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id], name: "products_org_id_pk" }),
  unique("products_org_sku_unique").on(table.organizationId, table.sku),
]);

export const policyDocuments = pgTable("policy_documents", {
  organizationId: text("org_id").notNull(),
  id: uuid("id").defaultRandom().notNull(),
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id], name: "policy_documents_org_id_pk" }),
  unique("policy_documents_org_name_unique").on(table.organizationId, table.name),
]);

export const policyPassages = pgTable("policy_passages", {
  organizationId: text("org_id").notNull(),
  documentId: uuid("document_id").notNull(),
  line: integer("line").notNull(),
  content: text("content").notNull(),
  embedding: vector1024("embedding").notNull(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.documentId, table.line], name: "policy_passages_org_document_line_pk" }),
  foreignKey({
    columns: [table.organizationId, table.documentId],
    foreignColumns: [policyDocuments.organizationId, policyDocuments.id],
    name: "policy_passages_document_org_fk",
  }).onDelete("cascade"),
]);

export const orders = pgTable("orders", {
  organizationId: text("org_id").notNull(),
  id: uuid("id").defaultRandom().notNull(),
  customerId: uuid("customer_id").notNull(),
  status: text("status").notNull(),
  placedAt: timestamp("placed_at", { withTimezone: true }).defaultNow().notNull(),
  draftId: uuid("draft_id"),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id], name: "orders_org_id_pk" }),
  foreignKey({
    columns: [table.organizationId, table.customerId],
    foreignColumns: [customers.organizationId, customers.id],
    name: "orders_customer_org_fk",
  }).onDelete("restrict"),
  uniqueIndex("orders_org_draft_id_unique").on(table.organizationId, table.draftId)
    .where(sql`${table.draftId} IS NOT NULL`),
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
]);
