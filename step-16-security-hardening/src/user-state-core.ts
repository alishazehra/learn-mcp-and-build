import type { Draft } from "./user-state";

export type WriteWindow = { allowed: boolean; calls: number[]; retryAt: number; retryAfterSeconds: number };
export type SalesReportTask = {
  taskId: string;
  createdAt: number;
  expiresAt: number;
  confirmation: "awaiting" | "confirming" | "confirmed" | "declining" | "declined";
};

export const SALES_REPORT_TASK_RETENTION_MS = 30 * 60 * 1000;

export function createSalesReportTask(taskId: string, now: number): SalesReportTask {
  return { taskId, createdAt: now, expiresAt: now + SALES_REPORT_TASK_RETENTION_MS, confirmation: "awaiting" };
}

export function claimSalesReportResponse(
  record: SalesReportTask,
  confirmed: boolean,
  now: number,
): { record: SalesReportTask; shouldApply: boolean } | null {
  if (record.expiresAt <= now) return null;
  if (record.confirmation !== "awaiting") return { record, shouldApply: false };
  return {
    record: { ...record, confirmation: confirmed ? "confirming" : "declining" },
    shouldApply: true,
  };
}

export function finishSalesReportTaskResponse(record: SalesReportTask, confirmed: boolean): SalesReportTask {
  return { ...record, confirmation: confirmed ? "confirmed" : "declined" };
}

export function salesReportTaskRecordKey(taskId: string): string {
  return `sales_report_task:${taskId}`;
}

export function consumeWriteCall(previous: number[], now: number): WriteWindow {
  const calls = previous.filter((time) => time > now - 60_000);
  if (calls.length >= 20) {
    const retryAt = calls[0]! + 60_000;
    return { allowed: false, calls, retryAt, retryAfterSeconds: Math.max(1, Math.ceil((retryAt - now) / 1000)) };
  }
  calls.push(now);
  return { allowed: true, calls, retryAt: now, retryAfterSeconds: 0 };
}

export interface AtomicWriteStore {
  transaction<T>(run: (txn: { get<T>(key: string): Promise<T | undefined>; put(key: string, value: unknown): Promise<void> }) => Promise<T>): Promise<T>;
}

export function consumeWriteCallAtomically(storage: AtomicWriteStore, now = Date.now()) {
  return storage.transaction(async (txn) => {
    const outcome = consumeWriteCall(await txn.get<number[]>("write_calls") ?? [], now);
    if (outcome.allowed) await txn.put("write_calls", outcome.calls);
    return { allowed: outcome.allowed, retryAt: outcome.retryAt, retryAfterSeconds: outcome.retryAfterSeconds };
  });
}

export function consumeUserRequest(previous: number[], now: number, maximum = 120): WriteWindow {
  const calls = previous.filter((time) => time > now - 60_000);
  if (calls.length >= maximum) {
    const retryAt = calls[0]! + 60_000;
    return { allowed: false, calls, retryAt, retryAfterSeconds: Math.max(1, Math.ceil((retryAt - now) / 1000)) };
  }
  calls.push(now);
  return { allowed: true, calls, retryAt: now, retryAfterSeconds: 0 };
}

export function consumeUserRequestAtomically(storage: AtomicWriteStore, now = Date.now(), maximum = 120) {
  return storage.transaction(async (txn) => {
    const outcome = consumeUserRequest(await txn.get<number[]>("mcp_requests") ?? [], now, maximum);
    if (outcome.allowed) await txn.put("mcp_requests", outcome.calls);
    return { allowed: outcome.allowed, retryAt: outcome.retryAt, retryAfterSeconds: outcome.retryAfterSeconds };
  });
}

export function userStateName(orgId: string, userId: string): string {
  if (!orgId || !userId) throw new Error("Verified company and user IDs are required.");
  return `org:${encodeURIComponent(orgId)}:user:${encodeURIComponent(userId)}`;
}

export function salesReportTaskStorageKey(orgId: string, userId: string, taskId: string): string {
  return `${userStateName(orgId, userId)}:${salesReportTaskRecordKey(taskId)}`;
}

export function addDraftLine(current: Draft | null, productId: string, quantity: number, now: number): Draft {
  const draft = current ?? { draftId: crypto.randomUUID(), items: [], updatedAt: now };
  const found = draft.items.find((item) => item.productId === productId);
  if (found) found.quantity += quantity;
  else draft.items.push({ productId, quantity });
  draft.updatedAt = now;
  return draft;
}

export async function saveDraftOrder<T>(
  draft: Draft,
  customerId: string,
  save: (input: { customerId: string; items: Draft["items"]; draftId: string }) => Promise<T>,
  complete: (draftId: string, order: T) => Promise<void>,
): Promise<T> {
  if (!draft.items.length) throw new Error("Draft must contain at least one product.");
  const order = await save({ customerId, items: draft.items, draftId: draft.draftId });
  await complete(draft.draftId, order);
  return order;
}
