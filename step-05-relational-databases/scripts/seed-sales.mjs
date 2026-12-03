import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { neon } from "@neondatabase/serverless";

const authDatabaseName = "learn-mcp-step-05-auth";
const activeCompanySql = `SELECT DISTINCT u.email AS userEmail, s.activeOrganizationId AS organizationId
FROM session AS s
JOIN user AS u ON u.id = s.userId
JOIN member AS m
  ON m.userId = s.userId
 AND m.organizationId = s.activeOrganizationId
WHERE s.activeOrganizationId IS NOT NULL
  AND s.expiresAt > CAST(strftime('%s', 'now') AS INTEGER) * 1000`;

export function organizationIdsForUserFromD1Output(value, expectedEmail) {
  const ids = new Set();
  const email = expectedEmail.trim().toLowerCase();
  function visit(node) {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
    } else if (node && typeof node === "object") {
      if (typeof node.organizationId === "string" && node.organizationId.length > 0 &&
          typeof node.userEmail === "string" && node.userEmail.trim().toLowerCase() === email) {
        ids.add(node.organizationId);
      }
      for (const child of Object.values(node)) visit(child);
    }
  }
  visit(value);
  return [...ids];
}

export function resolveUserActiveOrganization(value, expectedEmail) {
  if (typeof expectedEmail !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(expectedEmail.trim())) {
    throw new Error("Set SEED_USER_EMAIL to the email address of the signed-in Step 05 account.");
  }
  const ids = organizationIdsForUserFromD1Output(value, expectedEmail);
  if (ids.length !== 1) {
    throw new Error(ids.length === 0
      ? "No unexpired D1 session for SEED_USER_EMAIL has a selected company membership; sign in as that account and select a company first."
      : "More than one selected company is active for SEED_USER_EMAIL; leave one intended active company session before seeding.");
  }
  return ids[0];
}

async function readDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  let contents;
  try {
    contents = await readFile(".dev.vars", "utf8");
  } catch {
    throw new Error("Set DATABASE_URL or put it in the ignored local .dev.vars file.");
  }
  const entry = contents.split(/\r?\n/).find((line) => /^\s*DATABASE_URL\s*=/.test(line));
  const raw = entry?.slice(entry.indexOf("=") + 1).trim();
  const value = raw?.replace(/^(['"])(.*)\1$/, "$2");
  if (!value) throw new Error("DATABASE_URL was not found in .dev.vars.");
  return value;
}

async function main() {
  const userEmail = process.env.SEED_USER_EMAIL;
  if (!userEmail) throw new Error("Set SEED_USER_EMAIL to the email address of the signed-in Step 05 account.");
  const databaseUrl = await readDatabaseUrl();
  const remote = process.env.SEED_AUTH_REMOTE === "1";
  const wranglerEntry = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
  const result = spawnSync(process.execPath, [wranglerEntry, "d1", "execute", authDatabaseName, ...(remote ? ["--remote"] : ["--local"]), "--command", activeCompanySql, "--json"], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status !== 0) {
    throw new Error(`Could not resolve the ${remote ? "remote" : "local"} Step 05 D1 session: ${result.stderr || result.stdout}`);
  }

  let organizationId;
  try {
    organizationId = resolveUserActiveOrganization(JSON.parse(result.stdout), userEmail);
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error("Wrangler returned unreadable D1 output; no sales data was written.");
    throw error;
  }

  const db = neon(databaseUrl);
  await db.query(
    `INSERT INTO staging.flat_sales
       (org_id,sale_id,order_id,order_date,customer_name,customer_email,customer_city,product_name,category_name,product_sku,product_price,quantity,status)
     SELECT $1,source.sale_id,source.order_id,source.order_date,source.customer_name,source.customer_email,source.customer_city,
            source.product_name,source.category_name,source.product_sku,source.product_price,source.quantity,source.status
     FROM staging.flat_sales AS source
     WHERE source.org_id=$2
       AND NOT EXISTS (SELECT 1 FROM staging.flat_sales AS target WHERE target.org_id=$1 AND target.sale_id=source.sale_id)`,
    [organizationId, "org_demo"],
  );
  const tables = [
    ["customers", "id,name,email,city,created_at", "org_id,id"],
    ["categories", "id,name", "org_id,id"],
    ["products", "id,category_id,sku,name,unit_price,created_at", "org_id,id"],
    ["orders", "id,customer_id,status,placed_at", "org_id,id"],
    ["order_items", "order_id,line_number,product_id,quantity,unit_price", "org_id,order_id,line_number"],
  ];
  for (const [table, columns, conflict] of tables) {
    await db.query(
      `INSERT INTO ${table} (org_id,${columns}) SELECT $1,${columns} FROM ${table} WHERE org_id=$2 ON CONFLICT (${conflict}) DO NOTHING`,
      [organizationId, "org_demo"],
    );
  }
  console.log(JSON.stringify({ copiedTables: ["staging.flat_sales", ...tables.map(([table]) => table)], destinationResolvedFrom: remote ? "remote D1 active session" : "local D1 active session" }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : "Sales seed failed.");
    process.exitCode = 1;
  });
}
