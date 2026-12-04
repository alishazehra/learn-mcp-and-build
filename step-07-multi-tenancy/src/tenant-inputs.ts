import { z } from "zod";
import { createOrderInput } from "./db/create-order.ts";
import { createCustomerInput } from "./db/create-customer.ts";
import { createProductInput } from "./db/create-product.ts";
import { listOrdersInput, salesSummaryInput } from "./db/sales-queries.ts";

const salesTableNames = ["customers", "products", "orders", "order_items"] as const;
const emptyInput = z.object({}).strict();
const pageInput = z.object({
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().min(0).max(10_000).optional(),
}).strict();
const orderInput = z.object({ id: z.string().uuid() }).strict();
const schemaInput = z.object({ table: z.enum(salesTableNames).optional() }).strict();

export const toolInputSchemas = {
  getActiveCompany: emptyInput,
  listOrganizations: emptyInput,
  list_customers: pageInput,
  listCustomers: pageInput,
  list_products: pageInput,
  listProducts: pageInput,
  list_orders: listOrdersInput,
  listOrders: listOrdersInput,
  create_customer: createCustomerInput,
  create_product: createProductInput,
  get_sales_summary: salesSummaryInput,
  create_order: createOrderInput,
  get_order: orderInput,
  get_schema: schemaInput,
  list_company_members: emptyInput,
} as const;
