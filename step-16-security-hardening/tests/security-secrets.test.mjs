import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const root = new URL("../", import.meta.url);
function filesUnder(relative) {
  const directory = new URL(relative, root);
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const child = new URL(`${relative.replace(/\/$/, "")}/${entry.name}`, root);
    return entry.isDirectory() ? filesUnder(`${relative.replace(/\/$/, "")}/${entry.name}`) : [child];
  });
}

test("runtime code and Worker config contain no credential values or private keys", () => {
  const runtimeFiles = [...filesUnder("src"), new URL("../wrangler.jsonc", import.meta.url)];
  const source = runtimeFiles.map((file) => readFileSync(file, "utf8")).join("\n");
  assert.doesNotMatch(source, /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/);
  assert.doesNotMatch(source, /postgres(?:ql)?:\/\/[^\s"'`]*:[^\s"'`@]+@/i);
  assert.doesNotMatch(source, /(?:Bearer\s+)[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{16,}\./i);
});

test("every ranked threat-model risk names executable regression-test proofs", () => {
  const security = readFileSync(new URL("../SECURITY.md", import.meta.url), "utf8");
  const tests = filesUnder("tests").map((file) => readFileSync(file, "utf8")).join("\n");
  for (const risk of [
    "cross-tenant authorization/data leak",
    "wrong-resource, expired, or forged bearer",
    "stale authority in delayed work",
    "state-handle hijacking / cross-user task or draft access",
    "prompt injection in untrusted sales text",
    "confirmation substitution/replay",
    "oauth metadata ssrf or redirect abuse",
    "malformed or oversized tool input / resource exhaustion",
    "secret or private data leakage through logs, errors, tool output, or widgets",
    "duplicate or lost asynchronous work",
  ]) assert.ok(security.toLowerCase().includes(risk), `missing threat-model row: ${risk}`);
  for (const proof of [
    "forced-RLS model hides tenant B customer, product, and order rows from tenant A",
    "Claude CIMD authorization, consent, code exchange, and MCP bearer verification work end to end",
    "a background publisher refuses after starter removal or approver demotion",
    "tasks/get hides another company's report and tasks/cancel cannot bypass typed confirmation",
    "a customer name containing an injected instruction is stored as data and triggers no extra write",
    "sealed confirmation state rejects replay from another company or user",
    "rate-limited tool calls are not executed and are audited without exposing arguments",
    "runtime code and Worker config contain no credential values or private keys",
    "CIMD metadata fetch rejects unsafe hosts and never follows redirects",
    "duplicate delivery with the same event ID runs its handler only once",
  ]) assert.ok(tests.includes(proof), `missing executable regression proof: ${proof}`);
});
