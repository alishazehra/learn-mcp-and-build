import assert from "node:assert/strict";
import { test } from "node:test";
import { processEventOnce } from "../src/event-delivery-core.ts";

const event = {
  eventId: "00000000-0000-4000-8000-000000000001",
  orgId: "company-a",
  userId: "user-a",
  requestId: "request-a",
  name: "sales.threshold_reached",
  payload: { month: "2026-12", total: 100, threshold: 100 },
};

class MemoryDeliveryStore {
  status = new Map();
  claims = 0;

  async claim(item) {
    const key = `${item.orgId}:${item.eventId}`;
    if (this.status.get(key) === "done") return "done";
    this.claims += 1;
    this.status.set(key, "processing");
    return "claimed";
  }

  async complete(item) { this.status.set(`${item.orgId}:${item.eventId}`, "done"); }
  async fail(item) { this.status.set(`${item.orgId}:${item.eventId}`, "failed"); }
}

test("an event for Company A is never handled in Company B's tenant context", async () => {
  const store = new MemoryDeliveryStore();
  let sideEffects = 0;
  const result = await processEventOnce(event, "company-b", store, async () => { sideEffects += 1; });

  assert.equal(result, "tenant_mismatch");
  assert.equal(store.claims, 0);
  assert.equal(sideEffects, 0);
});

test("duplicate delivery with the same event ID runs its handler only once", async () => {
  const store = new MemoryDeliveryStore();
  let sideEffects = 0;
  const deliver = async () => { sideEffects += 1; };

  assert.equal(await processEventOnce(event, "company-a", store, deliver), "delivered");
  assert.equal(await processEventOnce(event, "company-a", store, deliver), "duplicate");
  assert.equal(sideEffects, 1);
});
