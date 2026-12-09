import assert from "node:assert/strict";
import { test } from "node:test";
import {
  monthPointLabel,
  periodInputError,
  resolvePeriod,
} from "../src/db/periods.ts";

const now = new Date("2026-12-08T14:30:00.000Z");

test("named periods resolve to inclusive UTC boundaries", () => {
  const expected = {
    this_month: ["2026-12-01T00:00:00.000Z", "2026-12-08T14:30:00.000Z", "This month (Dec 2026)"],
    last_month: ["2026-11-01T00:00:00.000Z", "2026-11-30T23:59:59.999Z", "Last month (Nov 2026)"],
    last_quarter: ["2026-07-01T00:00:00.000Z", "2026-09-30T23:59:59.999Z", "Last quarter (Jul-Sep 2026)"],
    last_6_months: ["2026-07-01T00:00:00.000Z", "2026-12-08T14:30:00.000Z", "Last 6 months (Jul-Dec 2026)"],
    year_to_date: ["2026-01-01T00:00:00.000Z", "2026-12-08T14:30:00.000Z", "Year to date (Jan-Dec 2026)"],
    last_12_months: ["2026-01-01T00:00:00.000Z", "2026-12-08T14:30:00.000Z", "Last 12 months (Jan-Dec 2026)"],
    last_30_days: ["2026-11-08T14:30:00.000Z", "2026-12-08T14:30:00.000Z", "Last 30 days"],
  };

  for (const [period, [from, to, label]] of Object.entries(expected)) {
    const resolved = resolvePeriod({ period }, now);
    assert.equal(resolved.from, from, `${period} from`);
    assert.equal(resolved.to, to, `${period} to`);
    assert.equal(resolved.label, label, `${period} label`);
  }
});

test("calendar boundaries roll back across a year", () => {
  const january = new Date("2026-01-15T09:00:00.000Z");
  assert.equal(resolvePeriod({ period: "last_month" }, january).from, "2025-12-01T00:00:00.000Z");
  assert.equal(resolvePeriod({ period: "last_month" }, january).to, "2025-12-31T23:59:59.999Z");
  assert.equal(resolvePeriod({ period: "last_quarter" }, january).from, "2025-10-01T00:00:00.000Z");
  assert.equal(resolvePeriod({ period: "last_quarter" }, january).to, "2025-12-31T23:59:59.999Z");
  assert.equal(resolvePeriod({ period: "last_6_months" }, january).from, "2025-08-01T00:00:00.000Z");
});

test("a named month covers the whole calendar month", () => {
  const july = resolvePeriod({ month: "2026-07" }, now);
  assert.deepEqual(july, {
    from: "2026-07-01T00:00:00.000Z",
    to: "2026-07-31T23:59:59.999Z",
    label: "Jul 2026",
    key: "month",
  });
});

test("custom dates pass through unchanged and no selector means all orders", () => {
  assert.deepEqual(resolvePeriod({ from: "2026-01-02T00:00:00Z", to: "2026-01-09T00:00:00Z" }, now), {
    from: "2026-01-02T00:00:00Z",
    to: "2026-01-09T00:00:00Z",
    label: "Selected period",
    key: "custom",
  });
  assert.deepEqual(resolvePeriod({ from: "2026-01-02T00:00:00Z" }, now), {
    from: "2026-01-02T00:00:00Z",
    label: "Selected period",
    key: "custom",
  });
  assert.equal(resolvePeriod({}, now), undefined);
});

test("ambiguous selectors are rejected", () => {
  assert.match(periodInputError({ period: "last_month", month: "2026-07" }), /only one of/);
  assert.match(periodInputError({ period: "last_month", from: "2026-01-01T00:00:00Z", to: "2026-01-02T00:00:00Z" }), /only one of/);
  assert.match(periodInputError({ from: "2026-02-01T00:00:00Z", to: "2026-01-01T00:00:00Z" }), /earlier than or equal/);
  assert.equal(periodInputError({ from: "2026-01-01T00:00:00Z" }), null);
  assert.equal(periodInputError({ to: "2026-01-01T00:00:00Z" }), null);
  assert.equal(periodInputError({ period: "last_month" }), null);
  assert.equal(periodInputError({}), null);
});

test("chart month labels read a full date or a month key", () => {
  assert.equal(monthPointLabel("2026-07-01"), "Jul 2026");
  assert.equal(monthPointLabel("2026-11"), "Nov 2026");
  assert.equal(monthPointLabel("not-a-date"), "not-a-date");
});
