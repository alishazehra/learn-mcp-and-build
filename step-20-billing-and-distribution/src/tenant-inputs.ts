import { z } from "zod";
import { createOrderInput } from "./db/create-order.ts";
import { createCustomerInput } from "./db/create-customer.ts";
import { createProductInput } from "./db/create-product.ts";
import { listOrdersInput, salesSummaryInput } from "./db/sales-queries.ts";
import { salesOverviewInput } from "./db/sales-overview.ts";
import { addPolicyDocumentInput } from "./db/policy-documents.ts";
import { confirmationInputFields } from "./destructive-confirmation.ts";

const salesTableNames = ["customers", "products", "orders", "order_items"] as const;
const emptyInput = z.object({}).strict();
const searchInput = z.object({
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().min(0).max(10_000).optional(),
  search: z.string().trim().min(2).max(80).optional()
    .describe("Optional case-insensitive text to match in the name. Leave empty to list everything."),
}).strict();
const orderInput = z.object({ id: z.string().uuid() }).strict();
const addDraftInput = z.object({ productId: z.string().uuid(), quantity: z.number().int().min(1).max(100_000) }).strict();
const submitDraftInput = z.object({ customerId: z.string().uuid() }).strict();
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
  monthly_sales_threshold: z.number().finite().min(0).max(20_000_000).multipleOf(0.01).optional(),
}).strict().refine((input) => Object.values(input).some((value) => value !== undefined), {
  message: "Provide at least one playbook field to update. Set monthly_sales_threshold to 0 to disable the event.",
});

export const toolInputSchemas = {
  getActiveCompany: emptyInput,
  listOrganizations: emptyInput,
  switchCompany: z.object({ org_id_or_name: z.string().trim().min(1).max(200) }).strict(),
  list_customers: searchInput,
  listCustomers: searchInput,
  list_products: searchInput,
  listProducts: searchInput,
  list_orders: listOrdersInput,
  listOrders: listOrdersInput,
  create_customer: createCustomerInput,
  create_product: createProductInput,
  find_products: semanticSearchInput,
  search_sales_policy: z.object({ query: z.string().trim().min(2).max(2_000) }).strict(),
  add_policy_document: z.object({ ...addPolicyDocumentInput.shape, ...confirmationInputFields }).strict(),
  get_sales_summary: salesSummaryInput,
  get_sales_overview: salesOverviewInput,
  get_my_plan: emptyInput,
  upgrade_plan: z.object({ plan: z.enum(["pro", "team"]) }).strict(),
  create_order: z.object({ ...createOrderInput.shape, ...confirmationInputFields }).strict(),
  add_to_draft: addDraftInput,
  view_draft: emptyInput,
  clear_draft: z.object({ ...emptyInput.shape, ...confirmationInputFields }).strict(),
  submit_draft: z.object({ ...submitDraftInput.shape, ...confirmationInputFields }).strict(),
  get_order: orderInput,
  get_schema: schemaInput,
  start_sales_report: z.object({ ...confirmationInputFields }).strict(),
  generate_sales_report: z.object({ periodMonths: z.union([z.literal(12), z.literal(18)]).default(12), ...confirmationInputFields }).strict(),
  get_report_status: z.object({ runId: z.string().uuid() }).strict(),
  approve_report: z.object({ runId: z.string().uuid() }).strict(),
  list_company_members: emptyInput,
  get_company_playbook: emptyInput,
  update_company_playbook: z.object({ ...updateCompanyPlaybookInput.shape, ...confirmationInputFields }).strict(),
  list_recent_events: z.object({ limit: z.number().int().min(1).max(50).optional() }).strict(),
  get_sales_threshold: emptyInput,
  show_event_report: z.object({ event_id: z.string().uuid() }).strict(),
} as const;
