import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildListOrdersQuery,
  buildSalesSummaryQuery,
  decodeOrderCursor,
  encodeOrderCursor,
  listOrdersInput,
  salesSummaryInput,
} from "../src/db/sales-queries.ts";

const orgA = "org_company_a";
const customerB = "00000000-0000-4000-8000-000000000002";
const productB = "00000000-0000-4000-8000-000000000003";
const after = { placedAt: "2026-01-04T12:13:14.123456Z", id: "00000000-0000-4000-8000-000000000004" };

test("list_orders validates filters and bounds the date range", () => {
  const parsed = listOrdersInput.parse({
    from: "2026-01-01T00:00:00Z",
    to: "2026-01-31T23:59:59Z",
    customerId: customerB,
    productId: productB,
    limit: 10,
  });
  assert.equal(parsed.limit, 10);
  assert.equal(listOrdersInput.safeParse({ customerId: "not-a-uuid" }).success, false);
  assert.equal(listOrdersInput.safeParse({ unexpected: true }).success, false);
  assert.equal(listOrdersInput.safeParse({ from: "2026-02-01T00:00:00Z", to: "2026-01-01T00:00:00Z" }).success, false);

  const query = buildListOrdersQuery(orgA, parsed);
  assert.deepEqual(query.values, [orgA, parsed.from, parsed.to, customerB, productB, 11]);
  assert.match(query.text, /o\.placed_at >= \$2::timestamptz/);
  assert.match(query.text, /o\.placed_at <= \$3::timestamptz/);
  assert.match(query.text, /o\.customer_id = \$4::uuid/);
  assert.match(query.text, /filter_item\.product_id = \$5::uuid/);
  assert.match(query.text, /LIMIT \$6/);
});

test("order cursors preserve timestamp precision and use a stable composite key", () => {
  const cursor = encodeOrderCursor(after);
  assert.deepEqual(decodeOrderCursor(cursor), after);
  assert.throws(() => decodeOrderCursor("not-a-cursor"), /Invalid order cursor/);

  const query = buildListOrdersQuery(orgA, { cursor, limit: 5 });
  assert.match(query.text, /\(o\.placed_at, o\.id\) > \(\$2::timestamptz, \$3::uuid\)/);
  assert.match(query.text, /ORDER BY o\.placed_at ASC, o\.id ASC/);
  assert.deepEqual(query.values, [orgA, after.placedAt, after.id, 6]);
});

test("summaries provide monthly, product and customer groupings with parameterized dates", () => {
  for (const groupBy of ["month", "product", "customer"]) {
    const input = salesSummaryInput.parse({ groupBy, from: "2026-01-01T00:00:00Z" });
    const query = buildSalesSummaryQuery(orgA, input);
    assert.deepEqual(query.values, [orgA, input.from]);
    assert.match(query.text, /o\.org_id = \$1/);
    assert.match(query.text, /o\.placed_at >= \$2::timestamptz/);
    assert.match(query.text, /SUM\(i\.quantity \* i\.unit_price\)/);
    assert.match(query.text, /COUNT\(DISTINCT o\.id\)/);
    assert.match(query.text, /LIMIT 100/);
  }
  assert.equal(salesSummaryInput.safeParse({ groupBy: "region" }).success, false);
});

test("cross-tenant filter values cannot replace the verified tenant scope", () => {
  assert.equal(listOrdersInput.safeParse({ organizationId: "org_company_b" }).success, false);
  const query = buildListOrdersQuery(orgA, { productId: productB, customerId: customerB });
  assert.equal(query.values[0], orgA);
  assert.ok(!query.values.includes("org_company_b"));
  assert.match(query.text, /WHERE o\.org_id = \$1/);
  assert.match(query.text, /filter_item\.org_id = o\.org_id/);
  assert.match(query.text, /JOIN customers c ON c\.org_id = o\.org_id AND c\.id = o\.customer_id/);
});
