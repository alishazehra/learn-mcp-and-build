import { defineConfig } from "drizzle-kit";
import { existsSync, readFileSync } from "node:fs";

// Wrangler and Drizzle Kit are separate processes; load the local Worker value for migrations too.
const localVars = existsSync(".dev.vars") ? readFileSync(".dev.vars", "utf8") : "";
const localDatabaseUrl = localVars
  .split(/\r?\n/)
  .find((line) => line.startsWith("DATABASE_URL="))
  ?.slice("DATABASE_URL=".length)
  .trim()
  .replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, (_, doubleQuoted: string, singleQuoted: string) => doubleQuoted ?? singleQuoted);
const databaseUrl = process.env.DATABASE_URL ?? localDatabaseUrl ?? "";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./db/migrations",
  dbCredentials: { url: databaseUrl },
});
