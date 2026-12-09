import { describe, expect, test } from "vitest";
import {
  addDraftLine,
  claimSalesReportResponse,
  consumeUserRequest,
  consumeWriteCall,
  createSalesReportTask,
  finishSalesReportTaskResponse,
  SALES_REPORT_TASK_RETENTION_MS,
  salesReportTaskRecordKey,
  saveDraftOrder,
  userStateName,
} from "../../../src/user-state-core.ts";

const now = 1_800_000_000_000;

describe("rate limit windows", () => {
  test("allows twenty writes in a rolling minute and refuses the next", () => {
    let calls: number[] = [];
    for (let index = 0; index < 20; index += 1) {
      const outcome = consumeWriteCall(calls, now + index);
      expect(outcome.allowed).toBe(true);
      calls = outcome.calls;
    }
    const denied = consumeWriteCall(calls, now + 20);
    expect(denied.allowed).toBe(false);
    expect(denied.retryAt).toBe(now + 60_000);
    expect(denied.retryAfterSeconds).toBe(60);
  });

  test("forgets calls older than the window", () => {
    const outcome = consumeWriteCall([now - 61_000, now - 60_001], now);
    expect(outcome.allowed).toBe(true);
    expect(outcome.calls).toEqual([now]);
  });

  test("request limits accept a caller-specific maximum", () => {
    const previous = Array.from({ length: 5 }, (_, index) => now + index);
    expect(consumeUserRequest(previous, now, 5).allowed).toBe(false);
    expect(consumeUserRequest(previous, now, 6).allowed).toBe(true);
  });
});

describe("sales report task state", () => {
  test("expires after the retention window", () => {
    const task = createSalesReportTask("task-1", now);
    expect(task.expiresAt).toBe(now + SALES_REPORT_TASK_RETENTION_MS);
    expect(claimSalesReportResponse(task, true, task.expiresAt)).toBeNull();
  });

  test("claims once, then reports that a second response must not apply", () => {
    const task = createSalesReportTask("task-1", now);
    const claimed = claimSalesReportResponse(task, true, now + 1);
    expect(claimed?.shouldApply).toBe(true);
    expect(claimed?.record.confirmation).toBe("confirming");
    expect(claimSalesReportResponse(claimed!.record, false, now + 2)?.shouldApply).toBe(false);
    expect(finishSalesReportTaskResponse(claimed!.record, true).confirmation).toBe("confirmed");
    expect(finishSalesReportTaskResponse(claimed!.record, false).confirmation).toBe("declined");
  });

  test("storage keys are namespaced by company and user", () => {
    expect(salesReportTaskRecordKey("task-1")).toBe("sales_report_task:task-1");
    expect(userStateName("org-a", "user-a")).toBe("org:org-a:user:user-a");
    expect(() => userStateName("", "user-a")).toThrow(/required/);
  });
});

describe("draft orders", () => {
  test("combines repeated products and keeps the draft id", () => {
    const first = addDraftLine(null, "product-a", 2, now);
    const second = addDraftLine(first, "product-a", 3, now + 1);
    const third = addDraftLine(second, "product-b", 1, now + 2);
    expect(third.draftId).toBe(first.draftId);
    expect(third.items).toEqual([
      { productId: "product-a", quantity: 5 },
      { productId: "product-b", quantity: 1 },
    ]);
    expect(third.updatedAt).toBe(now + 2);
  });

  test("saves an order before completing the draft, and keeps it on failure", async () => {
    const draft = addDraftLine(null, "product-a", 1, now);
    const completions: string[] = [];
    const order = await saveDraftOrder(
      draft,
      "customer-a",
      async (input) => ({ orderId: "order-1", ...input }),
      async (draftId) => { completions.push(draftId); },
    );
    expect(order.orderId).toBe("order-1");
    expect(completions).toEqual([draft.draftId]);

    await expect(saveDraftOrder(draft, "customer-a", async () => {
      throw new Error("save failed");
    }, async () => {
      completions.push("must-not-complete");
    })).rejects.toThrow("save failed");
    expect(completions).toEqual([draft.draftId]);
  });

  test("refuses an empty draft before saving", async () => {
    await expect(saveDraftOrder(
      { draftId: "draft-1", items: [], updatedAt: now },
      "customer-a",
      async () => "saved",
      async () => undefined,
    )).rejects.toThrow(/at least one product/);
  });
});
