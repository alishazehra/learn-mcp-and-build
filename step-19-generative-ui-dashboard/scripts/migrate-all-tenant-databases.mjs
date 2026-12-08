import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { environment, requiredUrl, targetsFor } from "./neon-targets.mjs";

// Migrates every database on both Step 19 Neon branches (`--env all`), or one
// environment's two databases with `--env production` or `--env staging`.
// Numbered history is checked before each database is touched, so a divergent
// branch stops safely. `--env` defaults to staging, so `--env all` is explicit.
const targets = targetsFor(environment()).map((target) => ({
  ...target,
  url: requiredUrl(target, "owner"),
}));

const journal = JSON.parse(readFileSync(new URL("../db/migrations/meta/_journal.json", import.meta.url), "utf8"));
const migrations = journal.entries.map((entry) => {
  const contents = readFileSync(new URL(`../db/migrations/${entry.tag}.sql`, import.meta.url), "utf8");
  return {
    tag: entry.tag,
    hash: createHash("sha256").update(contents).digest("hex"),
    createdAt: entry.when,
    statements: contents.split(/^--> statement-breakpoint\s*$/m).map((sql) => sql.trim()).filter(Boolean),
  };
});

const failures = [];
for (const { label, url, database } of targets) {
  const client = new Client({ connectionString: url });
  try {
    await client.connect();
    const identity = await client.query("SELECT current_database() AS database, current_user AS role");
    if (identity.rows[0]?.database !== database || identity.rows[0]?.role !== "neondb_owner") {
      throw new Error(`Safety stop: ${label} migration URL did not resolve to its expected database as neondb_owner.`);
    }

    await client.query("CREATE SCHEMA IF NOT EXISTS drizzle");
    await client.query(`CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (
      id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint
    )`);
    const existing = await client.query("SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at");
    const actual = existing.rows.map((row) => ({ hash: row.hash, createdAt: Number(row.created_at) }));
    const expected = migrations.map(({ hash, createdAt }) => ({ hash, createdAt }));
    if (actual.length > expected.length || actual.some((entry, index) =>
      entry.hash !== expected[index]?.hash || entry.createdAt !== expected[index]?.createdAt)) {
      throw new Error(`Safety stop: ${label} database has a divergent numbered migration history.`);
    }

    for (const migration of migrations.slice(actual.length)) {
      await client.query("BEGIN");
      try {
        for (const statement of migration.statements) await client.query(statement);
        await client.query(
          "INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)",
          [migration.hash, migration.createdAt],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      }
    }
    console.log(`Applied ${migrations.length} numbered migrations to ${label} (${database}); existing matching history was preserved.`);
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error
      ? ` PostgreSQL code: ${String(error.code)}.` : "";
    const message = error instanceof Error ? error.message : "unknown database error";
    failures.push(`${label}: ${message}${code}`);
    console.error(`${label} migration stopped safely: ${message}${code}`);
  } finally {
    await client.end().catch(() => undefined);
  }
}

if (failures.length > 0) {
  throw new Error(`Some tenant databases remain unmigrated: ${failures.join("; ")}`);
}
