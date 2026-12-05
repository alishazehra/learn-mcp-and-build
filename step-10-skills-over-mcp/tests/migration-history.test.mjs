import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { neon } from "@neondatabase/serverless";

function localValue(name) {
  if (!existsSync(".dev.vars")) return undefined;
  const vars = readFileSync(".dev.vars", "utf8");
  return vars.split(/\r?\n/).find((line) => line.startsWith(`${name}=`))?.slice(name.length + 1).trim();
}

test("step-10-dev migration baseline matches each migration exactly once", async (t) => {
  const databaseUrl = process.env.STEP_10_MIGRATION_TEST_URL ??
    localValue("STEP_10_SHARED_DATABASE_URL") ?? localValue("DATABASE_URL");
  const expectedHost = process.env.STEP_10_MIGRATION_TEST_HOST ??
    localValue("STEP_10_NEON_HOST") ?? localValue("STEP_10_DEV_NEON_HOST");
  if (!databaseUrl || !expectedHost || expectedHost.startsWith("replace-with-") || new URL(databaseUrl).hostname === "HOST") {
    t.skip("Set the Step 10 development branch and host in ignored .dev.vars to verify migration history.");
    return;
  }
  assert.equal(new URL(databaseUrl).hostname, expectedHost, "test is restricted to the configured Step 10 development branch");

  const journal = JSON.parse(readFileSync("db/migrations/meta/_journal.json", "utf8"));
  const expected = journal.entries.map((entry) => ({
    hash: createHash("sha256").update(readFileSync(`db/migrations/${entry.tag}.sql`)).digest("hex"),
    createdAt: entry.when,
  }));
  const sql = neon(databaseUrl);
  const history = await sql`SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at`;
  assert.deepEqual(history.map(({ hash, created_at }) => ({ hash, createdAt: Number(created_at) })), expected);
});
