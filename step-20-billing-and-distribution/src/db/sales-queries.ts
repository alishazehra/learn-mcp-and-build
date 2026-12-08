import { z } from "zod";
import { periodFields, refinePeriodInput } from "./periods.ts";

const timestamp = z.string().datetime({ offset: true });
const uuid = z.string().uuid();

export const listOrdersInput = z.object({
  limit: z.number().int().min(1).max(100).optional(),
  ...periodFields,
  customerId: uuid.optional(),
  productId: uuid.optional(),
  cursor: z.string().min(1).max(256).optional(),
}).strict().superRefine(refinePeriodInput);

export const salesSummaryInput = z.object({
  groupBy: z.enum(["month", "product", "customer"]),
  ...periodFields,
  topN: z.number().int().min(1).max(25).optional()
    .describe("For product or customer grouping, return only the N highest-revenue groups."),
}).strict().superRefine(refinePeriodInput).superRefine((input, ctx) => {
  if (input.topN !== undefined && input.groupBy === "month") {
    ctx.addIssue({ code: "custom", message: "topN applies only to product or customer grouping", path: ["topN"] });
  }
});

export type ListOrdersInput = z.infer<typeof listOrdersInput>;
export type SalesSummaryInput = z.infer<typeof salesSummaryInput>;
export type OrderCursor = { placedAt: string; id: string };
export type ParameterizedQuery = { text: string; values: unknown[] };

const cursorSchema = z.object({ placedAt: timestamp, id: uuid }).strict();

export function encodeOrderCursor(cursor: OrderCursor): string {
  const json = JSON.stringify(cursor);
  return btoa(json).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function decodeOrderCursor(value: string): OrderCursor {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - base64.length % 4) % 4);
  let decoded: unknown;
  try {
    decoded = JSON.parse(atob(padded));
  } catch {
    throw new Error("Invalid order cursor.");
  }
  const parsed = cursorSchema.safeParse(decoded);
  if (!parsed.success) throw new Error("Invalid order cursor.");
  return parsed.data;
}

export function buildListOrdersQuery(
  organizationId: string,
  input: ListOrdersInput,
): ParameterizedQuery {
  const values: unknown[] = [organizationId];
  const predicates = ["o.org_id = $1"];
  const bind = (value: unknown) => {
    values.push(value);
    return `$${values.length}`;
  };

  if (input.from) predicates.push(`o.placed_at >= ${bind(input.from)}::timestamptz`);
  if (input.to) predicates.push(`o.placed_at <= ${bind(input.to)}::timestamptz`);
  if (input.customerId) predicates.push(`o.customer_id = ${bind(input.customerId)}::uuid`);
  if (input.productId) {
    const productParameter = bind(input.productId);
    predicates.push(`EXISTS (
      SELECT 1 FROM order_items filter_item
      WHERE filter_item.org_id = o.org_id
        AND filter_item.order_id = o.id
        AND filter_item.product_id = ${productParameter}::uuid
    )`);
  }
  if (input.cursor) {
    const cursor = decodeOrderCursor(input.cursor);
    const placedAt = bind(cursor.placedAt);
    const id = bind(cursor.id);
    predicates.push(`(o.placed_at, o.id) > (${placedAt}::timestamptz, ${id}::uuid)`);
  }

  const limit = bind((input.limit ?? 20) + 1);
  return {
    text: `SELECT o.id, o.customer_id AS "customerId", c.name AS "customerName",
                  o.status,
                  to_char(o.placed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "placedAt"
           FROM orders o
           JOIN customers c ON c.org_id = o.org_id AND c.id = o.customer_id
           WHERE ${predicates.join(" AND ")}
           ORDER BY o.placed_at ASC, o.id ASC
           LIMIT ${limit}`,
    values,
  };
}

export function buildSalesSummaryQuery(
  organizationId: string,
  input: SalesSummaryInput,
): ParameterizedQuery {
  const values: unknown[] = [organizationId];
  const predicates = ["o.org_id = $1"];
  if (input.from) {
    values.push(input.from);
    predicates.push(`o.placed_at >= $${values.length}::timestamptz`);
  }
  if (input.to) {
    values.push(input.to);
    predicates.push(`o.placed_at <= $${values.length}::timestamptz`);
  }

  const selectBy = {
    month: `date_trunc('month', o.placed_at)::date::text AS "period",
            NULL::uuid AS "entityId", NULL::text AS "entityName"`,
    product: `NULL::text AS "period", p.id AS "entityId", p.name AS "entityName"`,
    customer: `NULL::text AS "period", c.id AS "entityId", c.name AS "entityName"`,
  }[input.groupBy];
  const join = `JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.id
    ${input.groupBy === "product" ? "JOIN products p ON p.org_id = i.org_id AND p.id = i.product_id" : ""}
    ${input.groupBy === "customer" ? "JOIN customers c ON c.org_id = o.org_id AND c.id = o.customer_id" : ""}`;
  const groupBy = input.groupBy === "month"
    ? "date_trunc('month', o.placed_at)"
    : input.groupBy === "product" ? "p.id, p.name" : "c.id, c.name";
  // Months read in time order; products and customers rank by revenue so the
  // model can answer "top N" directly instead of re-sorting the rows.
  const orderBy = input.groupBy === "month" ? groupBy : 'revenue DESC, "entityName"';
  let limit = "100";
  if (input.groupBy !== "month") {
    values.push(input.topN ?? 100);
    limit = `$${values.length}`;
  }

  return {
    text: `SELECT ${selectBy},
                  COALESCE(SUM(i.quantity * i.unit_price), 0)::numeric(14, 2) AS revenue,
                  COUNT(DISTINCT o.id)::integer AS "orderCount"
           FROM orders o
           ${join}
           WHERE ${predicates.join(" AND ")}
           GROUP BY ${groupBy}
           ORDER BY ${orderBy}
           LIMIT ${limit}`,
    values,
  };
}
