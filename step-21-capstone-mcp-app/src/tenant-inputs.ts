import { z } from "zod";
import { confirmationInputFields } from "./destructive-confirmation.ts";

const emptyInput = z.object({}).strict();
const pageInput = z.object({
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().min(0).max(10_000).optional(),
}).strict();
const searchInput = z.object({
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().min(0).max(10_000).optional(),
  search: z.string().trim().min(2).max(80).optional()
    .describe("Optional case-insensitive text to match in the name or SKU. Leave empty to list everything."),
}).strict();
const stockReason = z.enum(["purchase", "sale", "adjustment", "return", "count"]);

export const toolInputSchemas = {
  getActiveCompany: emptyInput,
  listOrganizations: emptyInput,
  switchCompany: z.object({ org_id_or_name: z.string().trim().min(1).max(200) }).strict(),

  list_products: searchInput,
  get_stock_level: z.object({ productId: z.string().uuid() }).strict(),
  update_stock: z.object({
    productId: z.string().uuid(),
    quantityDelta: z.number().int().min(-100_000).max(100_000).refine((value) => value !== 0, "quantityDelta must not be zero"),
    reason: stockReason,
    note: z.string().trim().max(500).optional(),
    ...confirmationInputFields,
  }).strict(),
  list_suppliers: pageInput,
  create_purchase_order: z.object({
    supplierId: z.string().uuid(),
    items: z.array(z.object({
      productId: z.string().uuid(),
      quantity: z.number().int().min(1).max(100_000),
      unitCost: z.number().finite().min(0.01).max(9_999_999.99),
    }).strict()).min(1).max(20),
  }).strict(),
  list_purchase_orders: z.object({ limit: z.number().int().min(1).max(100).optional() }).strict(),
  open_reorder_form: emptyInput,
  get_inventory_dashboard: emptyInput,
  update_supplier: z.object({
    supplierId: z.string().uuid(),
    name: z.string().trim().min(1).max(200).optional(),
    email: z.string().trim().email().max(320).optional(),
    phone: z.string().trim().max(40).optional(),
    paymentTermsDays: z.number().int().min(0).max(365).optional(),
    notes: z.string().trim().max(1_000).optional(),
  }).strict().refine((input) =>
    [input.name, input.email, input.phone, input.paymentTermsDays, input.notes].some((value) => value !== undefined),
  "Provide at least one supplier field to update."),
  approve_purchase_order: z.object({
    purchaseOrderId: z.string().uuid(),
    decision: z.enum(["approved", "rejected"]),
    ...confirmationInputFields,
  }).strict(),
  start_csv_import: z.object({
    csv: z.string().min(1).max(100_000)
      .describe("CSV text with the header supplier_sku,product_name,price,stock_qty and one product per row."),
  }).strict(),
  get_import_status: z.object({ jobId: z.string().trim().min(1).max(120) }).strict(),

  get_my_plan: emptyInput,
  upgrade_plan: z.object({ plan: z.enum(["pro", "team"]) }).strict(),
} as const;
