import assert from "node:assert/strict";
import { test } from "node:test";
import { addDraftLine, consumeWriteCallAtomically, draftMatchesSnapshot, saveDraftOrder, userStateName } from "../src/user-state-core.ts";

class SerializedStorage {
  values = new Map();
  tail = Promise.resolve();

  async transaction(run) {
    let unlock;
    const previous = this.tail;
    this.tail = new Promise((resolve) => { unlock = resolve; });
    await previous;
    try {
      return await run({
        get: async (key) => this.values.get(key),
        put: async (key, value) => { this.values.set(key, value); },
      });
    } finally {
      unlock();
    }
  }
}

test("same user ID in different companies resolves to different Durable Objects", () => {
  const objects = new Map();
  const namespace = {
    idFromName: (name) => name,
    get: (id) => objects.get(id) ?? objects.set(id, { id }).get(id),
  };
  const first = namespace.get(namespace.idFromName(userStateName("org-a", "user-1")));
  const second = namespace.get(namespace.idFromName(userStateName("org-b", "user-1")));
  assert.notEqual(first.id, second.id);
  assert.equal(objects.size, 2);
  assert.throws(() => userStateName("", "user-1"), /required/);
});

test("twenty concurrent write checks pass and later calls are rate limited", async () => {
  const storage = new SerializedStorage();
  const now = 1_800_000_000_000;
  const results = await Promise.all(Array.from({ length: 60 }, () => consumeWriteCallAtomically(storage, now)));
  assert.equal(results.filter((item) => item.allowed).length, 20);
  assert.equal(results.filter((item) => !item.allowed).length, 40);
  const denied = results.find((item) => !item.allowed);
  assert.equal(denied.retryAfterSeconds, 60);
  assert.equal(denied.retryAt, now + 60_000);
});

test("draft flow combines lines and clears state only after the Neon save succeeds", async () => {
  let draft = addDraftLine(null, "product-a", 2, 100);
  const previousDraft = draft;
  draft = addDraftLine(draft, "product-a", 3, 200);
  draft = addDraftLine(draft, "product-b", 1, 300);
  assert.deepEqual(draft.items, [{ productId: "product-a", quantity: 5 }, { productId: "product-b", quantity: 1 }]);
  assert.notEqual(draft.draftId, previousDraft.draftId);
  assert.equal(draftMatchesSnapshot(draft, previousDraft.draftId, previousDraft.updatedAt), false);
  assert.equal(draftMatchesSnapshot(draft, draft.draftId, draft.updatedAt), true);

  const completion = [];
  const created = await saveDraftOrder(
    draft,
    "customer-a",
    async (input) => ({ orderId: "order-1", ...input }),
    async (draftId, order) => completion.push({ draftId, order }),
  );
  assert.equal(created.orderId, "order-1");
  assert.equal(completion[0].draftId, draft.draftId);

  await assert.rejects(saveDraftOrder(draft, "customer-a", async () => { throw new Error("save failed"); }, async () => {
    assert.fail("failed order saves must leave the draft untouched");
  }), /save failed/);
});
