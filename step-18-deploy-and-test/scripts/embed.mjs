import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { deterministicTestEmbedding, EMBEDDING_DIMENSIONS, EMBEDDING_MODEL, validateEmbeddings } from "../src/embeddings.ts";
import { replacePolicyDocumentForTenant } from "../src/db/policy-documents.ts";
import { environment, expectedHost, targetsFor } from "./neon-targets.mjs";

const varsPath = fileURLToPath(new URL("../.dev.vars", import.meta.url));
const vars = existsSync(varsPath) ? readFileSync(varsPath, "utf8") : "";
const localValues = Object.fromEntries(vars.split(/\r?\n/).filter((line) => line.includes("="))
  .map((line) => {
    const separator = line.indexOf("=");
    const key = line.slice(0, separator);
    const value = line.slice(separator + 1).trim()
      .replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, (_, doubleQuoted, singleQuoted) => doubleQuoted ?? singleQuoted);
    return [key, value];
  }));

function setting(name) {
  return process.env[name] || localValues[name];
}

function parseRules(contents) {
  const lines = contents.trim().split(/\r?\n/);
  const rules = lines.map((line, index) => {
    const match = line.match(/^\s*(\d+)\.\s+(.+?)\s*$/);
    if (!match || Number(match[1]) !== index + 1) {
      throw new Error("Sales policy rules must be consecutively numbered from 1.");
    }
    return { line: Number(match[1]), content: match[2] };
  });
  if (rules.length !== 3 || rules.some((rule) => rule.content.length > 1_200)) {
    throw new Error("Each company policy must contain exactly three rules of at most 1,200 characters each.");
  }
  return rules;
}

const policies = {
  shared: {
    document: "Stockroom Shared Sales Policies",
    policy: `1. Sales representatives may discount an order by up to 10 percent. A larger discount requires sales manager approval.\n2. Unused products in their original packaging may be returned within 30 days of purchase.\n3. Approved customers may pay invoices within 30 days; new customers must prepay their first two orders.`,
  },
  "tenant-1": {
    document: "Acme Enterprise Sales Policies",
    policy: `1. Acme account managers may discount orders by up to 20 percent. A larger discount requires director approval.\n2. Sealed products may be returned within 45 days of delivery.\n3. Acme customers approved for credit may pay invoices within 45 days.`,
  },
};

const embeddingEnvironment = environment();
if (embeddingEnvironment === "all") {
  throw new Error("Run the embedding script with --env production or --env staging, one environment at a time.");
}
const companies = targetsFor(embeddingEnvironment).map((target) => ({
  label: target.label,
  urlSetting: target.owner,
  expectedDatabase: target.database,
  orgSetting: target.org,
  ...policies[target.tier],
}));

const expectedNeonHost = expectedHost(embeddingEnvironment);

const embeddingMode = setting("EMBEDDING_MODE") ?? "workers-ai";
if (embeddingMode !== "test" && embeddingMode !== "workers-ai") {
  throw new Error("EMBEDDING_MODE must be either test or workers-ai.");
}

function wranglerOauthToken() {
  const configRoots = [
    process.env.XDG_CONFIG_HOME,
    process.env.APPDATA ? join(process.env.APPDATA, "xdg.config") : undefined,
    join(homedir(), ".config"),
  ].filter(Boolean);
  for (const root of configRoots) {
    const configPath = join(root, ".wrangler", "config", "default.toml");
    if (!existsSync(configPath)) continue;
    const config = readFileSync(configPath, "utf8");
    const token = config.match(/^oauth_token\s*=\s*"([^"]+)"\s*$/m)?.[1];
    if (token) return token;
  }
  return undefined;
}

async function accountIdFor(token) {
  const configured = setting("CLOUDFLARE_ACCOUNT_ID");
  if (configured) return configured;
  const response = await fetch("https://api.cloudflare.com/client/v4/accounts?per_page=50", {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error(`Could not resolve the Cloudflare account for Workers AI (HTTP ${response.status}).`);
  const payload = await response.json();
  const accounts = payload?.result;
  if (!Array.isArray(accounts) || accounts.length !== 1 || typeof accounts[0]?.id !== "string") {
    throw new Error("Set CLOUDFLARE_ACCOUNT_ID because the current Cloudflare login does not resolve to exactly one account.");
  }
  return accounts[0].id;
}

async function embedWithWorkersAI(texts) {
  const directToken = setting("WORKERS_AI_API_TOKEN");
  const token = directToken ?? wranglerOauthToken();
  if (!token) throw new Error("Workers AI credentials are unavailable; set WORKERS_AI_API_TOKEN or log in with Wrangler.");
  const accountId = await accountIdFor(token);
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${EMBEDDING_MODEL}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ text: texts }),
  });
  if (!response.ok) throw new Error(`Workers AI embedding request failed (HTTP ${response.status}).`);
  const payload = await response.json();
  return validateEmbeddings(payload?.result, texts.length);
}

async function embedTexts(texts) {
  return embeddingMode === "test"
    ? texts.map((text) => deterministicTestEmbedding(text))
    : embedWithWorkersAI(texts);
}

const prepared = companies.map((company) => ({ ...company, rules: parseRules(company.policy) }));
const allRules = prepared.flatMap((company) => company.rules);
const embeddings = await embedTexts(allRules.map((rule) => rule.content));
if (embeddings.some((vector) => vector.length !== EMBEDDING_DIMENSIONS)) {
  throw new Error("Embedding response did not match the pgvector column dimension.");
}

const connections = [];
for (const company of prepared) {
  const connectionString = setting(company.urlSetting);
  if (!connectionString) throw new Error(`Missing ${company.urlSetting} in ignored .dev.vars.`);
  const url = new URL(connectionString);
  const database = decodeURIComponent(url.pathname.slice(1));
  if (url.hostname !== expectedNeonHost || database !== company.expectedDatabase || !["postgres:", "postgresql:"].includes(url.protocol)) {
    throw new Error(`Safety stop: ${company.label} URL must target ${company.expectedDatabase} on the configured ${embeddingEnvironment} Step 18 Neon host.`);
  }
  const client = new Client({ connectionString });
  await client.connect();
  const identity = await client.query(`SELECT current_database() AS database, current_user AS role,
    r.rolbypassrls AS bypass_rls FROM pg_roles r WHERE r.rolname = current_user`);
  const role = identity.rows[0];
  if (role?.database !== company.expectedDatabase || role.role !== "neondb_owner" || role.bypass_rls !== true) {
    await client.end();
    throw new Error(`Safety stop: ${company.label} must connect as neondb_owner to the expected Step 18 database.`);
  }
  const orgs = await client.query("SELECT DISTINCT org_id FROM public.products ORDER BY org_id");
  const configuredOrg = setting(company.orgSetting);
  if (configuredOrg?.startsWith("replace-with-")) {
    await client.end();
    throw new Error(`Replace the placeholder for ${company.orgSetting} in ignored .dev.vars before embedding policies.`);
  }
  const orgId = configuredOrg ?? (orgs.rows.length === 1 ? orgs.rows[0].org_id : undefined);
  if (!orgId) {
    await client.end();
    throw new Error(`Safety stop: set ${company.orgSetting} or seed a single product tenant in the ${company.label} database.`);
  }
  connections.push({ company, client, orgId });
}

const results = [];
try {
  for (const { company, client, orgId } of connections) {
    const rules = company.rules;
    const start = prepared.slice(0, prepared.indexOf(company)).reduce((count, entry) => count + entry.rules.length, 0);
    const companyEmbeddings = embeddings.slice(start, start + rules.length);
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      const stored = await replacePolicyDocumentForTenant(client, orgId, company.document, rules, companyEmbeddings);

      // Seeded products arrive without description embeddings, and semantic
      // product search only reads rows that have one.
      const missing = await client.query(
        `SELECT id, description FROM public.products
         WHERE org_id = $1 AND description_embedding IS NULL AND description <> ''
         ORDER BY id`,
        [orgId],
      );
      let productEmbeddings = 0;
      if (missing.rows.length) {
        const vectors = await embedTexts(missing.rows.map((row) => row.description));
        for (const [index, row] of missing.rows.entries()) {
          // pgvector accepts the text form, which also avoids pg turning the
          // array into a Postgres "{...}" array literal.
          await client.query(
            "UPDATE public.products SET description_embedding = $1::vector WHERE org_id = $2 AND id = $3",
            [`[${vectors[index].join(",")}]`, orgId, row.id],
          );
        }
        productEmbeddings = missing.rows.length;
      }

      await client.query("COMMIT");
      results.push({ database: company.label, orgId, document: company.document, passages: stored.passageCount, productEmbeddings });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  }

  const verification = [];
  for (const { company, client } of connections) {
    const counts = await client.query(
      "SELECT org_id, count(*)::int AS passages FROM public.policy_passages GROUP BY org_id ORDER BY org_id",
    );
    const discounts = await client.query(
      `SELECT d.org_id, d.name AS document, p.line, p.content
       FROM public.policy_passages p
       JOIN public.policy_documents d ON d.org_id = p.org_id AND d.id = p.document_id
       WHERE p.content ILIKE $1 ORDER BY d.org_id, d.name, p.line`,
      ["%discount%"],
    );
    verification.push({ database: company.label, passageCountsByOrg: counts.rows, discountPassages: discounts.rows });
  }
  console.log(JSON.stringify({ embeddingMode, model: embeddingMode === "test" ? "deterministicTestEmbedding" : EMBEDDING_MODEL, stored: results, verification }, null, 2));
} finally {
  await Promise.all(connections.map(({ client }) => client.end().catch(() => undefined)));
}
