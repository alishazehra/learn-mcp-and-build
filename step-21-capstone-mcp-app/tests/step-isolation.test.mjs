import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const config = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8").replace(/^\uFEFF/, ""));
const production = config;
const staging = config.env.staging;
const development = config.env.development;

test("Step 21 deploys one Worker with its own auth database and UserState Durable Object", () => {
  assert.equal(production.name, "learn-mcp-step-21");
  assert.equal(production.d1_databases[0].binding, "AUTH_DB");
  assert.equal(production.d1_databases[0].database_name, "learn-mcp-step-21-auth");
  assert.match(production.d1_databases[0].database_id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  assert.ok(production.durable_objects.bindings.some(({ name, class_name }) => name === "USER_STATE" && class_name === "UserState"));
  assert.ok(production.migrations.some(({ tag, new_sqlite_classes }) => tag === "v1" && new_sqlite_classes.includes("UserState")));
});

test("production and staging never share a database, queue or Workflow", () => {
  assert.equal(staging.name, "learn-mcp-step-21-staging");
  assert.equal(staging.d1_databases[0].database_name, "learn-mcp-step-21-staging-auth");
  assert.match(staging.d1_databases[0].database_id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  assert.notEqual(staging.d1_databases[0].database_id, production.d1_databases[0].database_id);

  // Step 21 connects directly to Neon with a DATABASE_URL secret, so no
  // environment declares a Hyperdrive binding and none reuses an earlier
  // step's config. The URL itself is a secret, never a config var.
  for (const environment of [production, staging, development]) {
    assert.equal(environment.hyperdrive, undefined, "Step 21 must not bind Hyperdrive");
  }
  assert.equal(production.vars.DATABASE_URL, undefined, "the Neon URL is a secret, never a config var");

  // The capstone chose Queues for the CSV import; Workflows, Events, Tasks and
  // cron triggers stay out. Production and staging each get their own queues.
  const queueNames = (environment) => environment.queues
    ? [...environment.queues.producers.map(({ queue }) => queue), ...environment.queues.consumers.map(({ queue }) => queue)]
    : [];
  for (const environment of [production, staging]) {
    assert.ok(environment.queues, "Queues are bound for the CSV import");
    assert.deepEqual(environment.queues.producers.map(({ binding }) => binding), ["IMPORT_QUEUE", "IMPORT_DLQ"]);
    const [main, deadLetter] = environment.queues.producers.map(({ queue }) => queue);
    const consumer = environment.queues.consumers.find(({ queue }) => queue === main);
    assert.equal(consumer.max_retries, 3, "a failed import is retried three times");
    assert.equal(consumer.dead_letter_queue, deadLetter);
    assert.ok(environment.queues.consumers.some(({ queue }) => queue === deadLetter), "the DLQ has a consumer");
  }
  for (const environment of [production, staging, development]) {
    assert.equal(environment.workflows, undefined);
    assert.equal(environment.triggers, undefined);
  }
  assert.equal(development.queues, undefined, "local development runs the direct import");
  const productionQueues = new Set(queueNames(production));
  for (const name of queueNames(staging)) {
    assert.ok(!productionQueues.has(name), `staging must not share queue ${name}`);
  }

  for (const environment of [production, staging]) {
    assert.equal(environment.ai.binding, "AI");
    assert.ok(environment.durable_objects.bindings.some(({ name, class_name }) => name === "USER_STATE" && class_name === "UserState"));
  }
  assert.notEqual(production.vars.BETTER_AUTH_URL, staging.vars.BETTER_AUTH_URL);
});

test("local development is bound to the staging resources and never reaches production", () => {
  assert.equal(development.vars.BETTER_AUTH_URL, "http://localhost:8787");
  assert.deepEqual(development.d1_databases[0].database_id, staging.d1_databases[0].database_id);
  assert.equal(development.observability.enabled, false);
});

test("Step 21 binds no resource from an earlier step", () => {
  const configText = JSON.stringify(config);
  for (const earlierStepId of [
    // Step 07
    "66852ae5-0008-464b-b72b-9d4b2a11a2c2",
    "af4e7a72f6754f4194356b3c64ed41c0",
    "e1ade312f393492994c63e9f4f143f9b",
    "5337cca268634cbd91b9f98d885da703",
    "9e14ea1b416c455baf6071e68de93f46",
    // Step 16, Step 17 and Step 18
    "d3359889-95c1-468f-bfc2-61167954827c",
    "c40078774d73431d8f419bd20afe62b5",
    "95b15bce9cc74078a30c89cbd82eab43",
    // Step 18: D1 auth databases
    "d1e712e2-2a35-4972-b5f2-94808cdc1440",
    "8f22c516-2405-4b4d-acb1-814e2e1d0f61",
    "9d8ba41cee5f4169b017c7027b2b2eb0",
    "0d22ac62ae2542159613f196319747d5",
    "cf1d8ac63bfa4123aa7e04c88af7ba6f",
    "3bebe6e37154445f86d1d86b35187cf2",
  ]) assert.ok(!configText.includes(earlierStepId), `Step 21 must not bind earlier-step resource ${earlierStepId}`);
});
