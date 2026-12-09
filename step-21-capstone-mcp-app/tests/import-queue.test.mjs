import assert from "node:assert/strict";
import { test } from "node:test";
import { consumeImportQueue, handleImportMessage, startCsvImport } from "../src/import-queue.ts";
import { readImportJob } from "../src/import-jobs.ts";

const ALISHA = "org-alisha-traders";
const LAHORE = "org-lahore-distributors";

function memoryKv() {
  const values = new Map();
  return {
    values,
    async get(key, type) {
      const value = values.get(key);
      if (value === undefined) return null;
      return type === "json" ? JSON.parse(value) : value;
    },
    async put(key, value) { values.set(key, value); },
    async delete(key) { values.delete(key); },
  };
}

function csvOf(count, bad = 0) {
  const lines = ["supplier_sku,product_name,price,stock_qty"];
  for (let index = 1; index <= count - bad; index += 1) {
    lines.push(`SKU-${index},Product ${index},${(index % 50) + 1}.50,${index % 10}`);
  }
  if (bad >= 1) lines.push(",Missing SKU,10.00,5");
  if (bad >= 2) lines.push("SKU-NEG,Negative price,-1,5");
  if (bad >= 3) lines.push("SKU-QTY,Bad quantity,10.00,1.5");
  if (bad >= 4) lines.push("SKU-1,Duplicate SKU,10.00,5");
  if (bad >= 5) lines.push("SKU-NONAME,,10.00,5");
  return lines.join("\n");
}

const message = (jobId) => ({ version: 1, orgId: ALISHA, userId: "user-alisha", jobId, csv: csvOf(3) });

function fakeMessage(body, attempts = 1) {
  const calls = { ack: 0, retry: [] };
  return {
    body,
    attempts,
    calls,
    ack() { calls.ack += 1; },
    retry(options) { calls.retry.push(options); },
  };
}

test("the queue consumer imports for the message's company and records the summary", async () => {
  const jobs = { CACHE: memoryKv() };
  const runs = [];
  const outcome = await handleImportMessage(
    { ...message("job-1"), csv: csvOf(500, 5) },
    {
      jobs,
      stillManager: async () => true,
      runImport: async (orgId, userId, rows) => {
        runs.push({ orgId, userId, rows: rows.length });
        return { imported: rows.length, failed: [{ line: 501, reason: "insert refused" }] };
      },
    },
  );

  assert.equal(outcome, "ack");
  assert.deepEqual(runs, [{ orgId: ALISHA, userId: "user-alisha", rows: 495 }]);
  const job = await readImportJob(jobs, { orgId: ALISHA }, "job-1");
  assert.equal(job.status, "complete");
  assert.equal(job.imported, 495);
  assert.equal(job.failed.length, 6, "five parse failures plus one database failure");
  assert.match(job.summary, /^imported 495 rows, failed 6 rows/);
  assert.match(job.summary, /line 497: supplier_sku is empty/);
});

test("Lahore cannot read Alisha's import status", async () => {
  const jobs = { CACHE: memoryKv() };
  await handleImportMessage(message("job-1"), {
    jobs,
    stillManager: async () => true,
    runImport: async () => ({ imported: 3, failed: [] }),
  });

  assert.ok(await readImportJob(jobs, { orgId: ALISHA }, "job-1"));
  assert.equal(await readImportJob(jobs, { orgId: LAHORE }, "job-1"), null);
});

test("a user demoted after queueing is refused and nothing is imported", async () => {
  const jobs = { CACHE: memoryKv() };
  let runs = 0;
  const outcome = await handleImportMessage(message("job-1"), {
    jobs,
    stillManager: async () => false,
    runImport: async () => { runs += 1; return { imported: 0, failed: [] }; },
  });

  assert.equal(outcome, "ack");
  assert.equal(runs, 0);
  const job = await readImportJob(jobs, { orgId: ALISHA }, "job-1");
  assert.equal(job.status, "failed");
  assert.match(job.summary, /no longer a manager/);
});

test("a transient database failure asks the queue to retry instead of losing the import", async () => {
  const jobs = { CACHE: memoryKv() };
  const outcome = await handleImportMessage(message("job-1"), {
    jobs,
    stillManager: async () => true,
    runImport: async () => { throw new Error("database down"); },
  });

  assert.equal(outcome, "retry");
  const job = await readImportJob(jobs, { orgId: ALISHA }, "job-1");
  assert.equal(job.status, "running");
});

test("after the retries, the dead-letter consumer marks the job failed and acks it", async () => {
  const jobs = { CACHE: memoryKv() };
  await handleImportMessage(message("job-1"), {
    jobs,
    stillManager: async () => true,
    runImport: async () => { throw new Error("database down"); },
  });

  const dead = fakeMessage(message("job-1"), 3);
  await consumeImportQueue({ queue: "learn-mcp-step-21-imports-dlq", messages: [dead] }, { CACHE: jobs.CACHE });

  assert.equal(dead.calls.ack, 1);
  assert.equal(dead.calls.retry.length, 0);
  const job = await readImportJob(jobs, { orgId: ALISHA }, "job-1");
  assert.equal(job.status, "failed");
  assert.match(job.summary, /dead-letter queue/);
});

test("a live queue failure is retried with a delay, not acked", async () => {
  const queued = fakeMessage(message("job-1"), 2);
  await consumeImportQueue(
    { queue: "learn-mcp-step-21-imports", messages: [queued] },
    {
      CACHE: memoryKv(),
      AUTH_DB: { prepare() { throw new Error("D1 down"); } },
      DATABASE_URL: "postgresql://direct-neon",
    },
  );

  assert.equal(queued.calls.ack, 0);
  assert.deepEqual(queued.calls.retry, [{ delaySeconds: 2 }], "attempt 2 waits 2 seconds before redelivery");
});

test("start_csv_import queues the job with the company and user and returns immediately", async () => {
  const jobs = { CACHE: memoryKv() };
  const sent = [];
  const started = await startCsvImport({
    jobs,
    queue: { async send(body) { sent.push(body); } },
    orgId: ALISHA,
    userId: "user-alisha",
    csv: csvOf(2),
    jobId: "job-1",
    runDirect: async () => { throw new Error("must not run directly when queued"); },
  });

  assert.equal(started.ok, true);
  assert.equal(started.mode, "queued");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].orgId, ALISHA);
  assert.equal(sent[0].userId, "user-alisha");
  assert.equal(sent[0].jobId, "job-1");
  assert.equal((await readImportJob(jobs, { orgId: ALISHA }, "job-1")).status, "queued");
});

test("a small CSV imports directly when the queue send fails", async () => {
  const jobs = { CACHE: memoryKv() };
  const started = await startCsvImport({
    jobs,
    queue: { async send() { throw new Error("queue down"); } },
    orgId: ALISHA,
    userId: "user-alisha",
    csv: csvOf(3),
    jobId: "job-1",
    runDirect: async (rows) => ({ imported: rows.length, failed: [] }),
  });

  assert.equal(started.ok, true);
  assert.equal(started.mode, "direct");
  const job = await readImportJob(jobs, { orgId: ALISHA }, "job-1");
  assert.equal(job.status, "complete");
  assert.match(job.summary, /^imported 3 rows, failed 0 rows/);
});

test("a CSV of 50 rows or more is never imported directly when the queue is down", async () => {
  const jobs = { CACHE: memoryKv() };
  let directRuns = 0;
  const started = await startCsvImport({
    jobs,
    queue: { async send() { throw new Error("queue down"); } },
    orgId: ALISHA,
    userId: "user-alisha",
    csv: csvOf(50),
    jobId: "job-1",
    runDirect: async () => { directRuns += 1; return { imported: 0, failed: [] }; },
  });

  assert.equal(started.ok, false);
  assert.equal(directRuns, 0);
  assert.equal((await readImportJob(jobs, { orgId: ALISHA }, "job-1")).status, "failed");
});

test("a CSV without the required columns is refused before a job is created", async () => {
  const jobs = { CACHE: memoryKv() };
  const started = await startCsvImport({
    jobs,
    orgId: ALISHA,
    userId: "user-alisha",
    csv: "sku,name\nA,B",
    runDirect: async () => ({ imported: 0, failed: [] }),
  });

  assert.equal(started.ok, false);
  assert.match(started.error, /missing column/);
  assert.equal(jobs.CACHE.values.size, 0);
});
