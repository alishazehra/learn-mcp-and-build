import { z } from "zod";
import type { TenantEnvelope } from "./tenant";

export type SalesReportParams = Readonly<{
  tenant: TenantEnvelope;
  runId: string;
  periodStart: string;
  periodEnd: string;
  requiresConfirmation?: boolean;
}>;

export type ReportConfirmationEvent = Readonly<{ orgId: string; runId: string; userId: string; confirmed: boolean }>;

export type ReportApprovalEvent = Readonly<{
  orgId: string;
  runId: string;
  approverUserId: string;
}>;

export type SalesReportTotals = Readonly<{
  orders: number;
  units: number;
  revenueCents: number;
}>;

export type SalesReportSummary = Readonly<{
  periodStart: string;
  periodEnd: string;
  totals: SalesReportTotals;
  byMonth: ReadonlyArray<Readonly<{ month: string } & SalesReportTotals>>;
  byProduct: ReadonlyArray<Readonly<{
    productId: string;
    sku: string;
    name: string;
    units: number;
    revenueCents: number;
  }>>;
  byCustomer: ReadonlyArray<Readonly<{
    customerId: string;
    name: string;
    orders: number;
    units: number;
    revenueCents: number;
  }>>;
}>;

export function formatSalesReportSummaryText(summary: SalesReportSummary): string {
  const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
  const topProducts = summary.byProduct.slice(0, 20);
  const topCustomers = summary.byCustomer.slice(0, 20);
  const lines = [
    `Period: ${summary.periodStart.slice(0, 10)} to ${summary.periodEnd.slice(0, 10)}`,
    `Totals: ${summary.totals.orders} orders, ${summary.totals.units} units, ${money(summary.totals.revenueCents)} revenue.`,
    "By month:",
    ...(summary.byMonth.length === 0
      ? ["- No orders in this period."]
      : summary.byMonth.map((month) => `- ${month.month}: ${month.orders} orders, ${month.units} units, ${money(month.revenueCents)} revenue`)),
    "Top products:",
    ...(topProducts.length === 0
      ? ["- No products sold in this period."]
      : topProducts.map((product) => `- ${product.name} (${product.sku}): ${product.units} units, ${money(product.revenueCents)} revenue`)),
    "Top customers:",
    ...(topCustomers.length === 0
      ? ["- No customer orders in this period."]
      : topCustomers.map((customer) => `- ${customer.name}: ${customer.orders} orders, ${customer.units} units, ${money(customer.revenueCents)} revenue`)),
  ];
  if (summary.byProduct.length > topProducts.length || summary.byCustomer.length > topCustomers.length) {
    lines.push("Showing the top 20 products and customers by revenue.");
  }
  return lines.join("\n");
}

const envelopeSchema = z.object({
  orgId: z.string().min(1).max(200),
  userId: z.string().min(1).max(200),
  requestId: z.string().min(1).max(200),
}).strict();

export const salesReportParamsSchema = z.object({
  tenant: envelopeSchema,
  runId: z.string().uuid(),
  periodStart: z.string().datetime({ offset: true }),
  periodEnd: z.string().datetime({ offset: true }),
  requiresConfirmation: z.boolean().optional(),
}).strict();

export const reportConfirmationEventSchema = z.object({
  orgId: z.string().min(1).max(200), runId: z.string().uuid(),
  userId: z.string().min(1).max(200), confirmed: z.boolean(),
}).strict();

export const reportApprovalEventSchema = z.object({
  orgId: z.string().min(1).max(200),
  runId: z.string().uuid(),
  approverUserId: z.string().min(1).max(200),
}).strict();

export type SalesReportAccumulator = {
  orderCount: number;
  unitCount: number;
  revenueCents: number;
  months: Record<string, SalesReportTotals>;
  products: Record<string, { sku: string; name: string; units: number; revenueCents: number }>;
  customers: Record<string, { name: string; orders: number; units: number; revenueCents: number }>;
};

export function emptySalesReportAccumulator(): SalesReportAccumulator {
  return { orderCount: 0, unitCount: 0, revenueCents: 0, months: {}, products: {}, customers: {} };
}

export type SalesReportPage = Readonly<{
  orders: ReadonlyArray<Readonly<{ id: string; placedAt: string; customerId: string; customerName: string }>>;
  items: ReadonlyArray<Readonly<{
    orderId: string;
    productId: string;
    sku: string;
    productName: string;
    quantity: number;
    unitPrice: string | number;
  }>>;
  nextCursor: Readonly<{ placedAt: string; orderId: string }> | null;
}>;

export function addSalesReportPage(
  current: SalesReportAccumulator,
  page: SalesReportPage,
): SalesReportAccumulator {
  const next: SalesReportAccumulator = {
    orderCount: current.orderCount + page.orders.length,
    unitCount: current.unitCount,
    revenueCents: current.revenueCents,
    months: { ...current.months },
    products: { ...current.products },
    customers: { ...current.customers },
  };

  const ordersById = new Map(page.orders.map((order) => [order.id, order]));
  for (const order of page.orders) {
    const month = order.placedAt.slice(0, 7);
    const existing = next.months[month] ?? { orders: 0, units: 0, revenueCents: 0 };
    next.months[month] = { ...existing, orders: existing.orders + 1 };
    const customer = next.customers[order.customerId] ?? {
      name: order.customerName, orders: 0, units: 0, revenueCents: 0,
    };
    next.customers[order.customerId] = { ...customer, orders: customer.orders + 1 };
  }

  for (const item of page.items) {
    const order = ordersById.get(item.orderId);
    if (!order) continue;
    const month = order.placedAt.slice(0, 7);
    const cents = Math.round(Number(item.unitPrice) * 100) * item.quantity;
    next.unitCount += item.quantity;
    next.revenueCents += cents;

    const monthTotals = next.months[month];
    next.months[month] = {
      ...monthTotals,
      units: monthTotals.units + item.quantity,
      revenueCents: monthTotals.revenueCents + cents,
    };

    const product = next.products[item.productId] ?? {
      sku: item.sku, name: item.productName, units: 0, revenueCents: 0,
    };
    next.products[item.productId] = {
      ...product,
      units: product.units + item.quantity,
      revenueCents: product.revenueCents + cents,
    };

    const customer = next.customers[order.customerId];
    next.customers[order.customerId] = {
      ...customer,
      units: customer.units + item.quantity,
      revenueCents: customer.revenueCents + cents,
    };
  }
  return next;
}

export function salesReportSummary(
  accumulator: SalesReportAccumulator,
  periodStart: string,
  periodEnd: string,
): SalesReportSummary {
  return {
    periodStart,
    periodEnd,
    totals: { orders: accumulator.orderCount, units: accumulator.unitCount, revenueCents: accumulator.revenueCents },
    byMonth: Object.entries(accumulator.months)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([month, totals]) => ({ month, ...totals })),
    byProduct: Object.entries(accumulator.products)
      .sort(([, left], [, right]) => right.revenueCents - left.revenueCents)
      .map(([productId, product]) => ({ productId, ...product })),
    byCustomer: Object.entries(accumulator.customers)
      .sort(([, left], [, right]) => right.revenueCents - left.revenueCents)
      .map(([customerId, customer]) => ({ customerId, ...customer })),
  };
}
