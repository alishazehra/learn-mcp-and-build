import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { neon } from "@neondatabase/serverless";

function localValue(name) {
  const vars = readFileSync(".dev.vars", "utf8");
  return vars.split(/\r?\n/).find((line) => line.startsWith(`${name}=`))?.slice(name.length + 1).trim();
}

test("step-06-dev migration baseline matches each migration exactly once", async () => {
  const databaseUrl = localValue("DATABASE_URL");
  assert.ok(databaseUrl, "DATABASE_URL must be set in ignored .dev.vars");
  assert.equal(new URL(databaseUrl).hostname, "ep-little-river-behqorm9.c-9.us-east-2.aws.neon.tech");

  const journal = JSON.parse(readFileSync("db/migrations/meta/_journal.json", "utf8"));
  const expected = journal.entries.map((entry) => ({
    hash: createHash("sha256").update(readFileSync(`db/migrations/${entry.tag}.sql`)).digest("hex"),
    createdAt: entry.when,
  }));
  const sql = neon(databaseUrl);
  const history = await sql`SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at`;
  assert.deepEqual(history.map(({ hash, created_at }) => ({ hash, createdAt: Number(created_at) })), expected);
});
