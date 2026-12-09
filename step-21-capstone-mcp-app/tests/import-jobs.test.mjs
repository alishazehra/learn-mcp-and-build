import assert from "node:assert/strict";
import { test } from "node:test";
import { importJobKey, readImportJob, saveImportJob } from "../src/import-jobs.ts";

const alisha = { orgId: "org-alisha-traders" };
const lahore = { orgId: "org-lahore-distributors" };

function memoryKv({ fail = false } = {}) {
  const values = new Map();
  return {
    values,
    async get(key, type) {
      if (fail) throw new Error("KV down");
      const value = values.get(key);
      return value === undefined ? null : type === "json" ? JSON.parse(value) : value;
    },
    async put(key, value, options) {
      if (fail) throw new Error("KV down");
      values.set(key, value);
      assert.equal(options.expirationTtl, 24 * 60 * 60);
    },
  };
}

const job = (jobId) => ({
  jobId, status: "complete", summary: "imported 495 rows, failed 5 rows",
  imported: 495, failed: [{ line: 3, reason: "price is not a positive number" }],
  updatedAt: "2026-12-09T00:00:00.000Z",
});

test("a job status round-trips for its own company", async () => {
  const kv = memoryKv();
  await saveImportJob({ CACHE: kv }, alisha, job("job-1"));
  assert.deepEqual(await readImportJob({ CACHE: kv }, alisha, "job-1"), job("job-1"));
});

test("Lahore cannot read Alisha's job, even with her exact job ID", async () => {
  const kv = memoryKv();
  await saveImportJob({ CACHE: kv }, alisha, job("job-1"));
  assert.equal(await readImportJob({ CACHE: kv }, lahore, "job-1"), null);
  assert.notEqual(importJobKey(alisha, "job-1"), importJobKey(lahore, "job-1"));
  assert.match(importJobKey(alisha, "job-1"), /^org:/);
});

test("an unknown job or a KV failure reads as not found, never an error", async () => {
  const kv = memoryKv();
  assert.equal(await readImportJob({ CACHE: kv }, alisha, "missing"), null);
  assert.equal(await readImportJob({ CACHE: memoryKv({ fail: true }) }, alisha, "job-1"), null);
});
