import { z } from "zod";
import { createOrderInput } from "./db/create-order.ts";
import { createCustomerInput } from "./db/create-customer.ts";
import { createProductInput } from "./db/create-product.ts";
import { listOrdersInput, salesSummaryInput } from "./db/sales-queries.ts";
import { addPolicyDocumentInput } from "./db/policy-documents.ts";
import { MAX_ORDER_IMPORT_CSV_BYTES } from "./order-imports.ts";

const salesTableNames = ["customers", "products", "orders", "order_items"] as const;
const emptyInput = z.object({}).strict();
const pageInput = z.object({
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().min(0).max(10_000).optional(),
}).strict();
const orderInput = z.object({ id: z.string().uuid() }).strict();
const addDraftInput = z.object({ productId: z.string().uuid(), quantity: z.number().int().min(1).max(100_000) }).strict();
const submitDraftInput = z.object({ customerId: z.string().uuid() }).strict();
const bulkImportOrdersInput = z.object({
  csv: z.string().min(1).max(MAX_ORDER_IMPORT_CSV_BYTES),
}).strict();
const getImportStatusInput = z.object({ importId: z.string().uuid() }).strict();
const schemaInput = z.object({ table: z.enum(salesTableNames).optional() }).strict();
const semanticSearchInput = z.object({
  query: z.string().trim().min(2).max(1_000),
  limit: z.number().int().min(1).max(5).optional(),
}).strict();
const playbookText = z.string().max(1_000);
const updateCompanyPlaybookInput = z.object({
  sales_targets: playbookText.optional(),
  product_terms: playbookText.optional(),
  signoff_steps: playbookText.optional(),
}).strict().refine((input) => Object.values(input).some((value) => value !== undefined), {
  message: "Provide at least one playbook field to update.",
});

export const toolInputSchemas = {
  getActiveCompany: emptyInput,
  listOrganizations: emptyInput,
  switchCompany: z.object({ org_id_or_name: z.string().trim().min(1).max(200) }).strict(),
  list_customers: pageInput,
  listCustomers: pageInput,
  list_products: pageInput,
  listProducts: pageInput,
  list_orders: listOrdersInput,
  listOrders: listOrdersInput,
  create_customer: createCustomerInput,
  create_product: createProductInput,
  find_products: semanticSearchInput,
  search_sales_policy: z.object({ query: z.string().trim().min(2).max(2_000) }).strict(),
  add_policy_document: addPolicyDocumentInput,
  get_sales_summary: salesSummaryInput,
  create_order: createOrderInput,
  bulk_import_orders: bulkImportOrdersInput,
  get_import_status: getImportStatusInput,
  add_to_draft: addDraftInput,
  view_draft: emptyInput,
  clear_draft: emptyInput,
  submit_draft: submitDraftInput,
  get_order: orderInput,
  get_schema: schemaInput,
  list_company_members: emptyInput,
  get_company_playbook: emptyInput,
  update_company_playbook: updateCompanyPlaybookInput,
} as const;
