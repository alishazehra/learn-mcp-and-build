import { describe, expect, test } from "vitest";
import {
  processEventOnce,
  type BusinessEventMessage,
  type DeliveryClaim,
  type EventDeliveryStore,
} from "../../../src/event-delivery-core.ts";

const event: BusinessEventMessage = {
  eventId: "9f1c2f7e-6a1e-4f3a-9a2b-3c4d5e6f7a8b",
  orgId: "org-a",
  userId: "user-a",
  requestId: "request-1",
  name: "order.created",
  payload: { orderId: "order-1" },
};

function createStore(claim: DeliveryClaim, calls: string[]): EventDeliveryStore {
  return {
    async claim() {
      calls.push("claim");
      return claim;
    },
    async complete() {
      calls.push("complete");
    },
    async fail(_event, error) {
      calls.push(`fail:${error}`);
    },
  };
}

describe("processEventOnce", () => {
  test("refuses an event tagged for another company before touching storage", async () => {
    const calls: string[] = [];
    let delivered = false;
    const result = await processEventOnce(event, "org-b", createStore("claimed", calls), async () => {
      delivered = true;
    });
    expect(result).toBe("tenant_mismatch");
    expect(calls).toEqual([]);
    expect(delivered).toBe(false);
  });

  test("does not deliver an event that was already completed", async () => {
    const calls: string[] = [];
    const result = await processEventOnce(event, "org-a", createStore("done", calls), async () => {
      calls.push("deliver");
    });
    expect(result).toBe("duplicate");
    expect(calls).toEqual(["claim"]);
  });

  test("reports a refused claim without delivering", async () => {
    const calls: string[] = [];
    const result = await processEventOnce(event, "org-a", createStore("refused", calls), async () => {
      calls.push("deliver");
    });
    expect(result).toBe("refused");
    expect(calls).toEqual(["claim"]);
  });

  test("reports a busy claim so the queue can retry later", async () => {
    const calls: string[] = [];
    const result = await processEventOnce(event, "org-a", createStore("busy", calls), async () => {
      calls.push("deliver");
    });
    expect(result).toBe("busy");
    expect(calls).toEqual(["claim"]);
  });

  test("delivers once and completes the claim", async () => {
    const calls: string[] = [];
    const result = await processEventOnce(event, "org-a", createStore("claimed", calls), async (delivered) => {
      calls.push(`deliver:${delivered.eventId}`);
    });
    expect(result).toBe("delivered");
    expect(calls).toEqual(["claim", `deliver:${event.eventId}`, "complete"]);
  });

  test("records a bounded failure and rethrows so the queue retries", async () => {
    const calls: string[] = [];
    const store = createStore("claimed", calls);
    await expect(processEventOnce(event, "org-a", store, async () => {
      throw new Error("x".repeat(600));
    })).rejects.toThrow("x".repeat(600));
    expect(calls[0]).toBe("claim");
    expect(calls[1]).toBe(`fail:${"x".repeat(500)}`);
  });
});
