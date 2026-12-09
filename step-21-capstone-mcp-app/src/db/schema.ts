import {
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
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

// The report summary type lived with the sales report subsystem removed in the
// Step 21 clean-out; the column stays for the sales tables the schema describes.
type SalesReportSummary = Record<string, unknown>;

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

export const imports = pgTable("imports", {
  organizationId: text("org_id").notNull(),
  id: uuid("id").defaultRandom().notNull(),
  userId: text("user_id").notNull(),
  requestId: text("request_id").notNull(),
  status: text("status").notNull().default("queueing"),
  totalRows: integer("total_rows").notNull(),
  totalBatches: integer("total_batches").notNull(),
  queuedBatches: integer("queued_batches").notNull().default(0),
  refusedReason: text("refused_reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id], name: "imports_org_id_pk" }),
  check("imports_status_check", sql`${table.status} IN ('queueing', 'queued', 'queue_failed', 'processing', 'completed', 'completed_with_errors', 'refused')`),
  check("imports_total_rows_positive", sql`${table.totalRows} > 0`),
  check("imports_total_batches_positive", sql`${table.totalBatches} > 0`),
  check("imports_queued_batches_range", sql`${table.queuedBatches} >= 0 AND ${table.queuedBatches} <= ${table.totalBatches}`),
  index("imports_org_user_created_idx").on(table.organizationId, table.userId, table.createdAt),
]);

export const importRows = pgTable("import_rows", {
  organizationId: text("org_id").notNull(),
  importId: uuid("import_id").notNull(),
  rowNumber: integer("row_number").notNull(),
  status: text("status").notNull().default("pending"),
  orderId: uuid("order_id"),
  reason: text("reason"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.importId, table.rowNumber], name: "import_rows_org_import_row_pk" }),
  uniqueIndex("import_rows_import_row_unique").on(table.importId, table.rowNumber),
  foreignKey({
    columns: [table.organizationId, table.importId],
    foreignColumns: [imports.organizationId, imports.id],
    name: "import_rows_import_org_fk",
  }).onDelete("cascade"),
  check("import_rows_status_check", sql`${table.status} IN ('pending', 'completed', 'failed', 'refused')`),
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

export const businessEvents = pgTable("business_events", {
  organizationId: text("org_id").notNull(),
  id: uuid("id").notNull(),
  name: text("name").notNull(),
  payload: jsonb("payload").notNull().$type<Record<string, string | number>>(),
  userId: text("user_id"),
  requestId: text("request_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  handledAt: timestamp("handled_at", { withTimezone: true }),
  deliveryError: text("delivery_error"),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id], name: "business_events_org_id_pk" }),
  index("business_events_org_created_idx").on(table.organizationId, table.createdAt),
  index("business_events_outbox_pending_idx").on(table.organizationId, table.createdAt)
    .where(sql`${table.publishedAt} IS NULL`),
]);

export const eventDeliveries = pgTable("event_deliveries", {
  organizationId: text("org_id").notNull(),
  eventId: uuid("event_id").notNull(),
  status: text("status").notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  error: text("error"),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.eventId], name: "event_deliveries_org_event_pk" }),
  foreignKey({
    columns: [table.organizationId, table.eventId],
    foreignColumns: [businessEvents.organizationId, businessEvents.id],
    name: "event_deliveries_event_fk",
  }).onDelete("cascade"),
  check("event_deliveries_status_check", sql`${table.status} IN ('processing', 'done', 'refused', 'failed')`),
]);

export const reports = pgTable("reports", {
  organizationId: text("org_id").notNull(),
  runId: uuid("run_id").primaryKey(),
  starterUserId: text("starter_user_id").notNull(),
  approverUserId: text("approver_user_id"),
  status: text("status").notNull().default("queued"),
  currentStep: text("current_step").notNull().default("Queued"),
  error: text("error"),
  reportJson: jsonb("report_json").$type<SalesReportSummary>(),
  periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
  periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  publishedAt: timestamp("published_at", { withTimezone: true }),
}, (table) => [
  check("reports_status_check", sql`${table.status} IN ('queued', 'running', 'awaiting_confirmation', 'awaiting_approval', 'approval_sent', 'published', 'refused', 'failed', 'cancelled')`),
  check("reports_period_order_check", sql`${table.periodEnd} > ${table.periodStart}`),
  index("reports_org_created_idx").on(table.organizationId, table.createdAt),
  index("reports_org_status_idx").on(table.organizationId, table.status, table.updatedAt),
]);
