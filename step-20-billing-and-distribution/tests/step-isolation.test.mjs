import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const config = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8").replace(/^\uFEFF/, ""));
const production = config;
const staging = config.env.staging;
const development = config.env.development;

test("Step 20 deploys one Worker with its own auth database and UserState Durable Object", () => {
  assert.equal(production.name, "learn-mcp-step-20");
  assert.equal(production.d1_databases[0].binding, "AUTH_DB");
  assert.equal(production.d1_databases[0].database_name, "learn-mcp-step-20-auth");
  assert.match(production.d1_databases[0].database_id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  assert.ok(production.durable_objects.bindings.some(({ name, class_name }) => name === "USER_STATE" && class_name === "UserState"));
  assert.ok(production.migrations.some(({ tag, new_sqlite_classes }) => tag === "v1" && new_sqlite_classes.includes("UserState")));
});

test("production and staging never share a database, Hyperdrive config, queue or Workflow", () => {
  assert.equal(staging.name, "learn-mcp-step-20-staging");
  assert.equal(staging.d1_databases[0].database_name, "learn-mcp-step-20-staging-auth");
  assert.match(staging.d1_databases[0].database_id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  assert.notEqual(staging.d1_databases[0].database_id, production.d1_databases[0].database_id);

  // Staging is code-only by design in Step 20: the Cloudflare account has
  // reached its 10-Hyperdrive limit and earlier steps are kept live, so no
  // staging Hyperdrive configs are created. These two exact strings keep
  // staging undeployable; any other malformed ID, or any production/staging
  // reuse, still fails.
  const stagingHyperdrivePlaceholders = new Set([
    "REPLACE_WITH_STEP19_STAGING_SHARED",
    "REPLACE_WITH_STEP19_STAGING_TENANT_1",
  ]);
  const isHyperdriveId = (id) => /^[0-9a-f]{32}$/i.test(id);

  const hyperdriveBindings = (environment) => environment.hyperdrive.map(({ binding }) => binding);
  assert.deepEqual(hyperdriveBindings(production), ["HYPERDRIVE_SHARED", "HYPERDRIVE_TENANT_1"]);
  assert.deepEqual(hyperdriveBindings(staging), ["HYPERDRIVE_SHARED", "HYPERDRIVE_TENANT_1"]);
  for (const { id } of production.hyperdrive) {
    assert.ok(isHyperdriveId(id), `production Hyperdrive ID must be real, got ${id}`);
  }
  for (const { id } of staging.hyperdrive) {
    assert.ok(
      isHyperdriveId(id) || stagingHyperdrivePlaceholders.has(id),
      `staging Hyperdrive ID must be real or one of the two code-only placeholders, got ${id}`,
    );
  }
  const productionHyperdrive = new Set(production.hyperdrive.map(({ id }) => id));
  const stagingHyperdrive = new Set(staging.hyperdrive.map(({ id }) => id));
  for (const { id } of staging.hyperdrive) {
    assert.ok(!productionHyperdrive.has(id), "staging must not reuse a production Hyperdrive config");
  }
  for (const { id } of production.hyperdrive) {
    assert.ok(!stagingHyperdrive.has(id), "production must not reuse a staging Hyperdrive config");
  }

  assert.deepEqual(production.workflows, [
    { name: "learn-mcp-step-20-sales-reports", binding: "SALES_REPORTS", class_name: "SalesReportWorkflow" },
  ]);
  assert.deepEqual(staging.workflows, [
    { name: "learn-mcp-step-20-staging-sales-reports", binding: "SALES_REPORTS", class_name: "SalesReportWorkflow" },
  ]);
  assert.deepEqual(production.queues.producers, [{ binding: "BUSINESS_EVENTS", queue: "learn-mcp-step-20-events" }]);
  assert.deepEqual(production.queues.consumers, [{
    queue: "learn-mcp-step-20-events", max_batch_size: 10, max_batch_timeout: 5,
    max_retries: 5, dead_letter_queue: "learn-mcp-step-20-events-dlq",
  }]);
  assert.deepEqual(staging.queues.producers, [{ binding: "BUSINESS_EVENTS", queue: "learn-mcp-step-20-staging-events" }]);
  assert.deepEqual(staging.queues.consumers, [{
    queue: "learn-mcp-step-20-staging-events", max_batch_size: 10, max_batch_timeout: 5,
    max_retries: 5, dead_letter_queue: "learn-mcp-step-20-staging-events-dlq",
  }]);

  for (const environment of [production, staging]) {
    assert.equal(environment.ai.binding, "AI");
    assert.ok(environment.durable_objects.bindings.some(({ name, class_name }) => name === "USER_STATE" && class_name === "UserState"));
  }
  // The production cron was removed: the Workers Free plan allows 5 cron
  // triggers and earlier steps use them all. Staging keeps its config entry.
  assert.equal(production.triggers, undefined);
  assert.deepEqual(staging.triggers.crons, ["* * * * *"]);
  assert.notEqual(production.vars.BETTER_AUTH_URL, staging.vars.BETTER_AUTH_URL);
});

test("local development is bound to the staging resources and never reaches production", () => {
  assert.equal(development.vars.BETTER_AUTH_URL, "http://localhost:8787");
  assert.deepEqual(development.d1_databases[0].database_id, staging.d1_databases[0].database_id);
  assert.deepEqual(development.hyperdrive, staging.hyperdrive);
  assert.deepEqual(development.workflows, [
    { name: "learn-mcp-step-20-development-sales-reports", binding: "SALES_REPORTS", class_name: "SalesReportWorkflow" },
  ]);
  assert.deepEqual(development.queues.producers, [{ binding: "BUSINESS_EVENTS", queue: "learn-mcp-step-20-development-events" }]);
  assert.equal(development.observability.enabled, false);
});

test("Step 20 binds no resource from an earlier step", () => {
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
    // Step 18: D1 auth databases and Hyperdrive configs
    "d1e712e2-2a35-4972-b5f2-94808cdc1440",
    "8f22c516-2405-4b4d-acb1-814e2e1d0f61",
    "9d8ba41cee5f4169b017c7027b2b2eb0",
    "0d22ac62ae2542159613f196319747d5",
    "cf1d8ac63bfa4123aa7e04c88af7ba6f",
    "3bebe6e37154445f86d1d86b35187cf2",
  ]) assert.ok(!configText.includes(earlierStepId), `Step 20 must not bind earlier-step resource ${earlierStepId}`);
});
