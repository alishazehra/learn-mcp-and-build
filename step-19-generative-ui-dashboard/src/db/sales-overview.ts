import { z } from "zod";
import { periodFields, refinePeriodInput } from "./periods.ts";
import type { ParameterizedQuery } from "./sales-queries.ts";

/**
 * The headline numbers behind the KPI card: current totals, the same-length
 * previous period, and the single best product and customer of the period.
 */
export const salesOverviewInput = z.object({
  ...periodFields,
  comparePrevious: z.boolean().optional()
    .describe("Set false to skip the previous-period comparison. Defaults to true."),
}).strict().superRefine(refinePeriodInput);

export type SalesOverviewInput = z.infer<typeof salesOverviewInput>;
export type DateRange = { from: string; to: string };

export type OverviewTotals = {
  revenue: number;
  orderCount: number;
  units: number;
  previousRevenue: number;
  previousOrderCount: number;
  previousUnits: number;
};

/** The equal-length window immediately before the chosen one, for comparison. */
export function previousRange(range: DateRange): DateRange {
  const from = Date.parse(range.from);
  const to = Date.parse(range.to);
  const span = to - from;
  return {
    from: new Date(from - span - 1).toISOString(),
    to: new Date(from - 1).toISOString(),
  };
}

export function totalsQuery(
  organizationId: string,
  current: DateRange,
  previous: DateRange,
): ParameterizedQuery {
  return {
    text: `SELECT
             COALESCE(SUM(CASE WHEN o.placed_at >= $2::timestamptz AND o.placed_at <= $3::timestamptz
               THEN i.quantity * i.unit_price END), 0)::numeric(14, 2) AS revenue,
             COUNT(DISTINCT CASE WHEN o.placed_at >= $2::timestamptz AND o.placed_at <= $3::timestamptz
               THEN o.id END)::integer AS "orderCount",
             COALESCE(SUM(CASE WHEN o.placed_at >= $2::timestamptz AND o.placed_at <= $3::timestamptz
               THEN i.quantity END), 0)::integer AS units,
             COALESCE(SUM(CASE WHEN o.placed_at >= $4::timestamptz AND o.placed_at <= $5::timestamptz
               THEN i.quantity * i.unit_price END), 0)::numeric(14, 2) AS "previousRevenue",
             COUNT(DISTINCT CASE WHEN o.placed_at >= $4::timestamptz AND o.placed_at <= $5::timestamptz
               THEN o.id END)::integer AS "previousOrderCount",
             COALESCE(SUM(CASE WHEN o.placed_at >= $4::timestamptz AND o.placed_at <= $5::timestamptz
               THEN i.quantity END), 0)::integer AS "previousUnits"
           FROM orders o
           JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.id
           WHERE o.org_id = $1
             AND o.status <> 'cancelled'
             AND o.placed_at >= LEAST($2::timestamptz, $4::timestamptz)
             AND o.placed_at <= GREATEST($3::timestamptz, $5::timestamptz)`,
    values: [organizationId, current.from, current.to, previous.from, previous.to],
  };
}

export function topProductQuery(organizationId: string, range: DateRange): ParameterizedQuery {
  return {
    text: `SELECT p.name,
                  SUM(i.quantity * i.unit_price)::numeric(14, 2) AS revenue,
                  SUM(i.quantity)::integer AS units
           FROM orders o
           JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.id
           JOIN products p ON p.org_id = i.org_id AND p.id = i.product_id
           WHERE o.org_id = $1 AND o.status <> 'cancelled'
             AND o.placed_at >= $2::timestamptz AND o.placed_at <= $3::timestamptz
           GROUP BY p.id, p.name
           ORDER BY revenue DESC, p.name
           LIMIT 1`,
    values: [organizationId, range.from, range.to],
  };
}

export function topCustomerQuery(organizationId: string, range: DateRange): ParameterizedQuery {
  return {
    text: `SELECT c.name,
                  SUM(i.quantity * i.unit_price)::numeric(14, 2) AS revenue,
                  COUNT(DISTINCT o.id)::integer AS "orderCount"
           FROM orders o
           JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.id
           JOIN customers c ON c.org_id = o.org_id AND c.id = o.customer_id
           WHERE o.org_id = $1 AND o.status <> 'cancelled'
             AND o.placed_at >= $2::timestamptz AND o.placed_at <= $3::timestamptz
           GROUP BY c.id, c.name
           ORDER BY revenue DESC, c.name
           LIMIT 1`,
    values: [organizationId, range.from, range.to],
  };
}

/** A fraction such as 0.12 for a 12% rise, or null when the previous value is zero. */
export function changeFraction(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous <= 0) return null;
  return Number(((current - previous) / previous).toFixed(4));
}

export function averageOrderTotal(revenue: number, orders: number): number {
  if (!Number.isFinite(revenue) || !Number.isFinite(orders) || orders <= 0) return 0;
  return Number((revenue / orders).toFixed(2));
}
