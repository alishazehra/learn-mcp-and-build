import { z } from "zod";
import type { QueryClient } from "./index";

const createOrderLineInput = z.object({
  productId: z.string().uuid(),
  quantity: z.number().int().min(1).max(100_000),
}).strict();

export const createOrderInput = z.object({
  customerId: z.string().uuid(),
  items: z.array(createOrderLineInput).min(1).max(50),
}).strict().superRefine(({ items }, context) => {
  const productIds = new Set<string>();
  items.forEach((item, index) => {
    if (productIds.has(item.productId)) {
      context.addIssue({
        code: "custom",
        path: ["items", index, "productId"],
        message: "Each product may appear only once; combine its quantity.",
      });
    }
    productIds.add(item.productId);
  });
});

export type CreateOrderInput = z.infer<typeof createOrderInput>;

export class CreateOrderValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CreateOrderValidationError";
  }
}

type CustomerRow = { id: string };
type ProductRow = { id: string; unit_price: string | number };
type CreatedOrderRow = { id: string; placed_at: Date | string };

export async function createOrderForTenant(
  client: QueryClient,
  organizationId: string,
  input: CreateOrderInput & { draftId?: string },
) {
  const customer = await client.query<CustomerRow>(
    "SELECT id FROM customers WHERE org_id = $1 AND id = $2 LIMIT 1",
    [organizationId, input.customerId],
  );
  if (customer.rowCount !== 1) {
    throw new CreateOrderValidationError("Customer was not found in this company.");
  }

  const productIds = input.items.map(({ productId }) => productId);
  const productResult = await client.query<ProductRow>(
    `SELECT id, unit_price
     FROM products
     WHERE org_id = $1 AND id = ANY($2::uuid[])
     FOR SHARE`,
    [organizationId, productIds],
  );
  if (productResult.rows.length !== productIds.length) {
    throw new CreateOrderValidationError("One or more products were not found in this company.");
  }
  const priceByProduct = new Map(productResult.rows.map((product) => [product.id, product.unit_price]));

  const orderResult = await client.query<CreatedOrderRow>(
    `INSERT INTO orders (org_id, customer_id, status, draft_id)
     VALUES ($1, $2, 'pending', $3)
     ON CONFLICT (org_id, draft_id) WHERE draft_id IS NOT NULL DO NOTHING
     RETURNING id, placed_at`,
    [organizationId, input.customerId, input.draftId ?? null],
  );
  let order = orderResult.rows[0];
  if (!order && input.draftId) {
    const existing = await client.query<CreatedOrderRow>(
      "SELECT id, placed_at FROM orders WHERE org_id = $1 AND draft_id = $2 LIMIT 1",
      [organizationId, input.draftId],
    );
    order = existing.rows[0];
    if (order) {
      const existingItems = await client.query(
        `SELECT line_number AS "lineNumber", product_id AS "productId", quantity, unit_price AS "unitPrice"
         FROM order_items WHERE org_id = $1 AND order_id = $2 ORDER BY line_number`,
        [organizationId, order.id],
      );
      return {
        order: { id: order.id, customerId: input.customerId, status: "pending", placedAt: order.placed_at },
        items: existingItems.rows.map((item) => ({ ...item, unitPrice: Number(item.unitPrice) })),
      };
    }
  }
  if (!order) throw new Error("Order could not be created.");

  const items = [];
  for (const [index, item] of input.items.entries()) {
    const unitPrice = priceByProduct.get(item.productId);
    if (unitPrice === undefined) {
      throw new CreateOrderValidationError("One or more products were not found in this company.");
    }
    const itemResult = await client.query(
      `INSERT INTO order_items (org_id, order_id, line_number, product_id, quantity, unit_price)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING line_number AS "lineNumber", product_id AS "productId", quantity, unit_price AS "unitPrice"`,
      [organizationId, order.id, index + 1, item.productId, item.quantity, unitPrice],
    );
    const createdItem = itemResult.rows[0];
    if (!createdItem) throw new Error("Order items could not be created.");
    items.push({ ...createdItem, unitPrice: Number(createdItem.unitPrice) });
  }

  return {
    order: { id: order.id, customerId: input.customerId, status: "pending", placedAt: order.placed_at },
    items,
  };
}
