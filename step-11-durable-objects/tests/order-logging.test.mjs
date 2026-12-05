import assert from "node:assert/strict";
import { test } from "node:test";
import { logOrderPersistenceFailure } from "../src/order-logging.ts";

test("submit_draft logs safe database diagnostics without SQL values or messages", () => {
  let record;
  logOrderPersistenceFailure({
    code: "42703",
    table: "orders",
    column: "draft_id",
    constraint: "orders_org_draft_id_unique",
    message: "secret customer id and database password",
    detail: "sensitive row values",
  }, (value) => { record = value; });

  assert.deepEqual(record, {
    event: "submit_draft_order_persistence_failed",
    code: "42703",
    table: "orders",
    column: "draft_id",
    constraint: "orders_org_draft_id_unique",
  });
});
