import { describe, expect, test } from "vitest";
import {
  addSalesReportPage,
  emptySalesReportAccumulator,
  formatSalesReportSummaryText,
  reportApprovalEventSchema,
  reportConfirmationEventSchema,
  salesReportParamsSchema,
  salesReportSummary,
  type SalesReportAccumulator,
} from "../../../src/sales-report-types.ts";

const runId = "9f1c2f7e-6a1e-4f3a-9a2b-3c4d5e6f7a8b";
const envelope = { orgId: "org-a", userId: "user-a", requestId: "request-1" };

describe("sales report schemas", () => {
  test("accept a complete workflow payload and reject extra fields", () => {
    const valid = {
      tenant: envelope,
      runId,
      periodStart: "2026-01-01T00:00:00.000Z",
      periodEnd: "2026-12-31T23:59:59.000Z",
      requiresConfirmation: true,
    };
    expect(salesReportParamsSchema.safeParse(valid).success).toBe(true);
    expect(salesReportParamsSchema.safeParse({ ...valid, orgId: "org-b" }).success).toBe(false);
    expect(salesReportParamsSchema.safeParse({ ...valid, runId: "not-a-uuid" }).success).toBe(false);
  });

  test("confirmation and approval events are bound to a report and company", () => {
    expect(reportConfirmationEventSchema.safeParse({ orgId: "org-a", runId, userId: "user-a", confirmed: true }).success).toBe(true);
    expect(reportConfirmationEventSchema.safeParse({ orgId: "org-a", runId, userId: "user-a", confirmed: "yes" }).success).toBe(false);
    expect(reportApprovalEventSchema.safeParse({ orgId: "org-a", runId, approverUserId: "admin-a" }).success).toBe(true);
    expect(reportApprovalEventSchema.safeParse({ orgId: "org-a", runId, approverUserId: "admin-a", extra: 1 }).success).toBe(false);
  });
});

describe("addSalesReportPage", () => {
  test("accumulates totals, months, products and customers across pages", () => {
    const first = addSalesReportPage(emptySalesReportAccumulator(), {
      orders: [{ id: "order-1", placedAt: "2026-01-15T10:00:00.000Z", customerId: "customer-a", customerName: "Acme" }],
      items: [{ orderId: "order-1", productId: "product-a", sku: "SKU-A", productName: "Widget", quantity: 2, unitPrice: "10.50" }],
      nextCursor: { placedAt: "2026-01-15T10:00:00.000Z", orderId: "order-1" },
    });
    const second = addSalesReportPage(first, {
      orders: [{ id: "order-2", placedAt: "2026-02-01T08:00:00.000Z", customerId: "customer-b", customerName: "Beta" }],
      items: [
        { orderId: "order-2", productId: "product-a", sku: "SKU-A", productName: "Widget", quantity: 1, unitPrice: 10.5 },
        { orderId: "order-missing", productId: "product-x", sku: "SKU-X", productName: "Ghost", quantity: 9, unitPrice: 1 },
      ],
      nextCursor: null,
    });

    expect(second.orderCount).toBe(2);
    expect(second.unitCount).toBe(3);
    expect(second.revenueCents).toBe(3150);
    expect(second.months["2026-01"]).toEqual({ orders: 1, units: 2, revenueCents: 2100 });
    expect(second.months["2026-02"]).toEqual({ orders: 1, units: 1, revenueCents: 1050 });
    expect(second.products["product-a"]).toEqual({ sku: "SKU-A", name: "Widget", units: 3, revenueCents: 3150 });
    expect(second.products["product-x"]).toBeUndefined();
    expect(second.customers["customer-a"]).toEqual({ name: "Acme", orders: 1, units: 2, revenueCents: 2100 });
  });

  test("does not mutate the accumulator it was given", () => {
    const original = emptySalesReportAccumulator();
    addSalesReportPage(original, {
      orders: [{ id: "order-1", placedAt: "2026-01-15T10:00:00.000Z", customerId: "customer-a", customerName: "Acme" }],
      items: [{ orderId: "order-1", productId: "product-a", sku: "SKU-A", productName: "Widget", quantity: 1, unitPrice: 1 }],
      nextCursor: null,
    });
    expect(original).toEqual({ orderCount: 0, unitCount: 0, revenueCents: 0, months: {}, products: {}, customers: {} });
  });
});

describe("salesReportSummary and its text", () => {
  test("sorts by revenue and formats the report", () => {
    const accumulator: SalesReportAccumulator = {
      orderCount: 2,
      unitCount: 3,
      revenueCents: 3150,
      months: {
        "2026-02": { orders: 1, units: 1, revenueCents: 1050 },
        "2026-01": { orders: 1, units: 2, revenueCents: 2100 },
      },
      products: {
        "product-a": { sku: "SKU-A", name: "Widget", units: 3, revenueCents: 3150 },
        "product-b": { sku: "SKU-B", name: "Gadget", units: 0, revenueCents: 0 },
      },
      customers: {
        "customer-a": { name: "Acme", orders: 2, units: 3, revenueCents: 3150 },
      },
    };
    const summary = salesReportSummary(accumulator, "2026-01-01T00:00:00.000Z", "2026-02-28T00:00:00.000Z");
    expect(summary.byMonth.map((month) => month.month)).toEqual(["2026-01", "2026-02"]);
    expect(summary.byProduct.map((product) => product.productId)).toEqual(["product-a", "product-b"]);

    const text = formatSalesReportSummaryText(summary);
    expect(text).toContain("Period: 2026-01-01 to 2026-02-28");
    expect(text).toContain("Totals: 2 orders, 3 units, $31.50 revenue.");
    expect(text).toContain("- Widget (SKU-A): 3 units, $31.50 revenue");
    expect(text).not.toContain("Showing the top 20");
  });

  test("says when there is no data and when the text is capped", () => {
    const empty = salesReportSummary(emptySalesReportAccumulator(), "2026-01-01T00:00:00.000Z", "2026-01-31T00:00:00.000Z");
    const emptyText = formatSalesReportSummaryText(empty);
    expect(emptyText).toContain("- No orders in this period.");
    expect(emptyText).toContain("- No products sold in this period.");

    const many: SalesReportAccumulator = {
      ...emptySalesReportAccumulator(),
      products: Object.fromEntries(Array.from({ length: 21 }, (_, index) => [
        `product-${index}`,
        { sku: `SKU-${index}`, name: `Product ${index}`, units: 1, revenueCents: index },
      ])),
    };
    expect(formatSalesReportSummaryText(salesReportSummary(many, "2026-01-01T00:00:00.000Z", "2026-01-31T00:00:00.000Z")))
      .toContain("Showing the top 20 products and customers by revenue.");
  });
});
