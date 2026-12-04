import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

const databases = [
  ["shared", "STEP_08_SHARED_DATABASE_URL", "shared"],
  ["enterprise", "STEP_08_ENTERPRISE_DATABASE_URL", "enterprise"],
];
const varsPath = fileURLToPath(new URL("../.dev.vars", import.meta.url));
const vars = existsSync(varsPath) ? readFileSync(varsPath, "utf8") : "";

function localValue(name) {
  return vars.split(/\r?\n/).find((line) => line.startsWith(`${name}=`))
    ?.slice(name.length + 1).trim()
    .replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, (_, doubleQuoted, singleQuoted) => doubleQuoted ?? singleQuoted);
}

const expectedHost = process.env.STEP_08_NEON_HOST ?? localValue("STEP_08_NEON_HOST");
if (!expectedHost || expectedHost.startsWith("replace-with-")) {
  throw new Error("Set STEP_08_NEON_HOST in ignored .dev.vars to the Step 08 Neon endpoint host.");
}

const targets = databases.map(([label, variable, expectedDatabase]) => {
  const value = process.env[variable] ?? localValue(variable);
  if (!value) throw new Error(`Missing ${variable}; no database values were printed or changed.`);
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error(`${variable} is not a valid PostgreSQL URL.`); }
  const database = decodeURIComponent(parsed.pathname.slice(1));
  if (parsed.hostname !== expectedHost ||
      (expectedDatabase === "shared" && database !== "neondb") ||
      (expectedDatabase === "enterprise" && database === "neondb") ||
      !["postgres:", "postgresql:"].includes(parsed.protocol)) {
    throw new Error(`Safety stop: ${label} URL must target the configured Step 08 Neon host and its distinct database.`);
  }
  return { label, value, expectedDatabase: database };
});

if (targets[0].expectedDatabase === targets[1].expectedDatabase) {
  throw new Error("Safety stop: Step 08 shared and enterprise URLs must target different databases.");
}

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
for (const { label, value, expectedDatabase } of targets) {
  const client = new Client({ connectionString: value });
  try {
    await client.connect();
    const identity = await client.query("SELECT current_database() AS database, current_user AS role");
    if (identity.rows[0]?.database !== expectedDatabase || identity.rows[0]?.role !== "neondb_owner") {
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
    console.log(`Applied ${migrations.length} numbered migrations to ${label} (${expectedDatabase}); existing matching history was preserved.`);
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
