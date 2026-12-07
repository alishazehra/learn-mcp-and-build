import assert from "node:assert/strict";
import { test } from "node:test";
import { auditedToolHandler } from "../src/tool-audit.ts";
import { consumeUserRequest, consumeUserRequestAtomically } from "../src/user-state-core.ts";

test("per-user request rate limit atomically caps all tool calls in a rolling minute", async () => {
  const now = 1_000_000;
  let calls = [];
  let transactionQueue = Promise.resolve();
  const memory = {
    async transaction(run) {
      const next = transactionQueue.then(() => run({
          async get(key) { return key === "mcp_requests" ? calls : undefined; },
          async put(key, value) { if (key === "mcp_requests") calls = value; },
        }));
      transactionQueue = next.then(() => undefined, () => undefined);
      return next;
    },
  };
  const outcomes = await Promise.all(Array.from({ length: 140 }, () => consumeUserRequestAtomically(memory, now, 120)));
  assert.equal(outcomes.filter(({ allowed }) => allowed).length, 120);
  assert.equal(outcomes.filter(({ allowed }) => !allowed).length, 20);
  assert.equal(consumeUserRequest([now - 60_001], now, 1).allowed, true);
});

test("tool audit records pseudonymous user, tool, time and outcome without arguments or PII", async () => {
  const logs = [];
  let called = false;
  const handler = auditedToolHandler("create_customer", { orgId: "org-1", userId: "private-user@example.test" },
    async () => ({ allowed: true, retryAfterSeconds: 0 }),
    async (input) => { called = true; return { structuredContent: { created: true, echoed: input.name } }; },
    (record) => logs.push(record));
  const result = await handler({ name: "secret customer@example.test" });
  assert.equal(called, true);
  assert.equal(result.structuredContent.created, true);
  assert.equal(logs.length, 1);
  assert.deepEqual(Object.keys(logs[0]).sort(), ["event", "result", "time", "tool", "user"]);
  assert.equal(logs[0].event, "mcp_tool_audit");
  assert.equal(logs[0].tool, "create_customer");
  assert.equal(logs[0].result, "success");
  assert.match(logs[0].time, /^\d{4}-\d\d-\d\dT/);
  assert.match(logs[0].user, /^[0-9a-f]{24}$/);
  assert.doesNotMatch(JSON.stringify(logs), /private-user|secret customer|example\.test/);
});

test("rate-limited tool calls are not executed and are audited without exposing arguments", async () => {
  const logs = [];
  let called = false;
  const handler = auditedToolHandler("delete_note", { orgId: "org-1", userId: "user-1" },
    async () => ({ allowed: false, retryAfterSeconds: 15 }),
    async () => { called = true; return {}; },
    (record) => logs.push(record));
  const result = await handler({ note: "sensitive" });
  assert.equal(called, false);
  assert.equal(result.isError, true);
  assert.equal(logs[0].result, "rate_limited");
  assert.doesNotMatch(JSON.stringify(logs), /sensitive/);
});
