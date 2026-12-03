import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { Pool } from "@neondatabase/serverless";

const stepDirectory = join(dirname(fileURLToPath(import.meta.url)), "..");
const migrationDirectory = join(stepDirectory, "db", "migrations");

export function validateMigrationFiles(files) {
  const numbered = files.filter((file) => /^\d{4}_[a-z0-9_-]+\.sql$/.test(file)).sort();
  if (numbered.length === 0) throw new Error("No numbered SQL migrations were found.");
  for (let i = 0; i < numbered.length; i++) {
    const expected = String(i + 1).padStart(4, "0");
    if (numbered[i].slice(0, 4) !== expected) {
      throw new Error(`Expected migration ${expected}; found ${numbered[i]}. Numbers must be unique and contiguous from 0001.`);
    }
  }
  return numbered;
}

async function databaseUrlFromEnvironmentOrVars() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    const localVars = await readFile(join(stepDirectory, ".dev.vars"), "utf8");
    const line = localVars.split(/\r?\n/).find((entry) => /^\s*DATABASE_URL\s*=/.test(entry));
    const raw = line?.slice(line.indexOf("=") + 1).trim();
    return raw?.replace(/^(['"])(.*)\1$/, "$2");
  } catch {
    return undefined;
  }
}

async function main() {
  const databaseUrl = await databaseUrlFromEnvironmentOrVars();
  if (!databaseUrl) throw new Error("Set DATABASE_URL before applying Neon migrations.");

  const files = validateMigrationFiles(await readdir(migrationDirectory));
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    await pool.query("CREATE TABLE IF NOT EXISTS public.step05_schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    for (const file of files) {
      const applied = await pool.query("SELECT 1 FROM public.step05_schema_migrations WHERE name = $1", [file]);
      if (applied.rowCount) continue;
      const content = await readFile(join(migrationDirectory, file), "utf8");
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(content);
        await client.query("INSERT INTO public.step05_schema_migrations (name) VALUES ($1)", [file]);
        await client.query("COMMIT");
        console.log(`applied ${file}`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : "Neon migration failed.");
    process.exitCode = 1;
  });
}
