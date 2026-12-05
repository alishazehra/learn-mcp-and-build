import type { Draft } from "./user-state";

export type WriteWindow = { allowed: boolean; calls: number[]; retryAt: number; retryAfterSeconds: number };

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

export function userStateName(orgId: string, userId: string): string {
  if (!orgId || !userId) throw new Error("Verified company and user IDs are required.");
  return `org:${encodeURIComponent(orgId)}:user:${encodeURIComponent(userId)}`;
}

export function addDraftLine(current: Draft | null, productId: string, quantity: number, now: number): Draft {
  const items = current?.items.map((item) => ({ ...item })) ?? [];
  const found = items.find((item) => item.productId === productId);
  if (found) found.quantity += quantity;
  else items.push({ productId, quantity });
  return {
    draftId: crypto.randomUUID(),
    items,
    updatedAt: Math.max(now, (current?.updatedAt ?? now - 1) + 1),
  };
}

export function draftMatchesSnapshot(
  current: Draft | null,
  draftId: string,
  updatedAt: number,
): boolean {
  return current?.draftId === draftId && current.updatedAt === updatedAt;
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
