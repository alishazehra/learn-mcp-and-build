import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { businessQuestionInputSchema, compareQuestion, questionSchema, runQuestionQuery, schemaDescription, sqlFor, toolReadOnlyAnnotations } from "../src/sales-queries.ts";
import { isUuid, orderIdSchema } from "../src/order-id.ts";
import { validateMigrationFiles } from "../scripts/migrate-neon.mjs";

const questions = ["monthly_revenue", "top_products", "best_customers", "revenue_by_city", "order_status_counts", "average_order_value", "repeat_customers", "category_revenue", "daily_orders", "largest_orders"];

test("the enum contains exactly ten supported business questions", () => {
  assert.deepEqual(questionSchema.options, questions);
  assert.equal(questionSchema.safeParse("drop_table").success, false);
  assert.equal(businessQuestionInputSchema.safeParse({ question: "top_products" }).success, true);
  assert.equal(businessQuestionInputSchema.safeParse({ question: "top_products", sql: "SELECT 1" }).success, false);
});

test("each question has fixed flat and normalized parameterized SQL", () => {
  for (const question of questions) {
    for (const design of ["flat", "normalized"]) {
      const query = sqlFor(question, design);
      assert.match(query, /\$1/);
      assert.doesNotMatch(query, /\$\{.*\}|\b(INSERT|UPDATE|DELETE|DROP)\b/i);
    }
  }
});

test("top_products ranks by historical line revenue and limits both designs to five", () => {
  for (const design of ["normalized", "flat"]) {
    const query = sqlFor("top_products", design);
    assert.match(query, /sum\((?:i\.)?quantity\s*\*\s*(?:i\.unit_price|product_price)\)/i);
    assert.match(query, /ORDER BY revenue DESC,\s*(?:p\.name|name) LIMIT 5/i);
    assert.doesNotMatch(query, /ORDER BY units DESC/i);
  }
});

test("get_order accepts canonical PostgreSQL UUIDs without imposing RFC version bits", async () => {
  const postgresUuid = "30000000-0000-0000-0000-000000000001";
  assert.equal(orderIdSchema.safeParse(postgresUuid).success, true);
  assert.equal(isUuid(postgresUuid), true);
  assert.equal(orderIdSchema.safeParse("not-a-uuid").success, false);
  assert.equal(isUuid("30000000-0000-0000-0000-00000000000z"), false);

  const index = await readFile(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.match(index, /inputSchema: z\.object\(\{ id: orderIdSchema \}\)/);
  assert.match(index, /eq\(orders\.organizationId, identity\.organizationId\).*eq\(orders\.id, args\.id\)/s);
  assert.match(index, /eq\(orderItems\.organizationId, identity\.organizationId\).*eq\(orderItems\.orderId, args\.id\)/s);
  assert.match(index, /unitPrice: orderItems\.unitPrice/);
});

test("flat comparisons atomize parallel multi-product cells before numeric aggregation", () => {
  for (const question of questions) {
    const query = sqlFor(question, "flat");
    assert.match(query, /WITH flat_lines AS/);
    assert.match(query, /unnest\(string_to_array\(f\.product_price, ','\)\) WITH ORDINALITY/);
    assert.match(query, /p\.position = c\.position AND p\.position = s\.position AND p\.position = v\.position/);
    assert.doesNotMatch(query, /f\.product_price\s*::\s*numeric/i);
  }
});

test("query execution always binds only the authenticated organization", async () => {
  let call;
  const fakeQuery = async (...args) => { call = args; return [{ value: 1 }]; };
  const rows = await runQuestionQuery(fakeQuery, "monthly_revenue", "org-authenticated", "normalized");
  assert.deepEqual(rows, [{ value: 1 }]);
  assert.deepEqual(call[1], ["org-authenticated"]);
  assert.match(call[0], /WHERE o\.org_id=\$1/);
});

test("all ten names execute fixed normalized and flat queries scoped with one bound tenant", async () => {
  for (const question of questions) {
    const calls = [];
    const fakeQuery = async (query, values) => { calls.push({ query, values }); return []; };
    await runQuestionQuery(fakeQuery, question, "tenant-a", "normalized");
    await runQuestionQuery(fakeQuery, question, "tenant-a", "flat");
    assert.equal(calls.length, 2);
    for (const { query, values } of calls) {
      assert.deepEqual(values, ["tenant-a"]);
      assert.match(query, /\$1/);
      assert.doesNotMatch(query, /tenant-a|\b(INSERT|UPDATE|DELETE|DROP)\b/i);
    }
  }
});

test("compare_designs executes the same named question on both schemas", async () => {
  const calls = [];
  const fakeQuery = async (query, values) => { calls.push({ query, values }); return [{ answer: "same question result" }]; };
  const result = await compareQuestion(fakeQuery, "top_products", "org-7");
  assert.equal(calls.length, 2);
  assert.match(calls[0].query, /FROM products/);
  assert.match(calls[1].query, /FROM staging\.flat_sales/);
  assert.deepEqual(calls.map((entry) => entry.values), [["org-7"], ["org-7"]]);
  assert.equal(result.equal, true);
});

test("largest-order comparison ignores schema-specific surrogate identifiers, not business values", async () => {
  const calls = [];
  const fakeQuery = async (query) => {
    calls.push(query);
    return query.includes("FROM staging.flat_sales")
      ? [{ order_id: "o-1", customer: "Amara", total: "12.00" }]
      : [{ order_id: "00000000-0000-4000-8000-000000000001", customer: "Amara", total: "12.00" }];
  };
  const result = await compareQuestion(fakeQuery, "largest_orders", "org-7");
  assert.equal(calls.length, 2);
  assert.equal(result.equal, true);
  assert.match(result.comparedBy, /customer and total/);
});

test("schema metadata is read-only and includes staging plus the final five tables", () => {
  assert.deepEqual(toolReadOnlyAnnotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true });
  for (const table of ["staging.flat_sales", "customers", "categories", "products", "orders", "order_items"]) {
    assert.ok(schemaDescription.some((entry) => entry.table === table), `missing ${table}`);
  }
  assert.equal(schemaDescription.length, 6);
  assert.match(schemaDescription.find((entry) => entry.table === "order_items").foreignKeys, /org_id/);
});

test("numbered migrations stage 1NF, 2NF, then 3NF with tenant keys and constraints", async () => {
  const base = new URL("../db/migrations/", import.meta.url);
  const migration1 = await readFile(new URL("0001_flat_sales.sql", base), "utf8");
  const migration2 = await readFile(new URL("0002_first_normal_form.sql", base), "utf8");
  const migration3 = await readFile(new URL("0003_second_normal_form.sql", base), "utf8");
  const migration4 = await readFile(new URL("0004_third_normal_form.sql", base), "utf8");
  assert.match(migration1, /CREATE TABLE staging\.flat_sales/);
  assert.match(migration1, /Alder Laptop, USB-C Dock/);
  assert.match(migration1, /'1299,149'/);
  assert.match(migration1, /'29,89'/);
  assert.match(migration1, /'Evanston'/);
  assert.match(migration2, /unnest\(string_to_array/);
  assert.match(migration2, /price\.n4/);
  assert.match(migration3, /2NF/);
  assert.match(migration3, /DISTINCT ON \(org_id,customer_email\)/);
  assert.match(migration3, /DISTINCT ON \(org_id,product_sku\)/);
  assert.match(migration4, /3NF/);
  for (const table of ["customers", "categories", "products", "orders", "order_items"]) {
    const definition = migration4.split(`CREATE TABLE ${table} (\n`)[1]?.split("\n);")[0];
    assert.ok(definition, `missing final table ${table}`);
    assert.match(definition, /org_id text NOT NULL/);
    assert.match(definition, /PRIMARY KEY\([^)]*org_id/);
    assert.match(definition, /CHECK\s*\(/i);
    assert.match(definition, /UNIQUE\s*\(/i);
  }
  assert.match(migration4, /FOREIGN KEY\(org_id,category_id\)/);
  assert.match(migration4, /FOREIGN KEY\s*\(org_id,customer_id\)/);
  assert.match(migration4, /FOREIGN KEY\(org_id,order_id\)/);
  assert.match(migration4, /FOREIGN KEY\(org_id,product_id\)/);
  assert.match(migration4, /sale-time price/);
  assert.doesNotMatch(migration4, /TRIGGER/i);
  assert.equal((migration4.match(/CREATE TABLE (customers|categories|products|orders|order_items) \(/g) ?? []).length, 5);
  for (const [name, ddl] of [["customers", migration4.split("CREATE TABLE customers (")[1]], ["categories", migration4.split("CREATE TABLE categories (")[1]], ["products", migration4.split("CREATE TABLE products (")[1]], ["orders", migration4.split("CREATE TABLE orders (")[1]], ["order_items", migration4.split("CREATE TABLE order_items (")[1]]]) {
    const tableDefinition = ddl.split("\n);")[0];
    assert.match(tableDefinition, /PRIMARY KEY\s*\([^)]*org_id/i, `${name} tenant primary key`);
    assert.match(tableDefinition, /UNIQUE\s*\(/i, `${name} unique constraint`);
    assert.match(tableDefinition, /CHECK\s*\(/i, `${name} check constraint`);
    assert.doesNotMatch(tableDefinition, /\borg_id text\s*,/i, `${name} org_id must be not null`);
  }
  assert.match(migration4, /FOREIGN KEY\(org_id,category_id\) REFERENCES categories\(org_id,id\)/);
  assert.match(migration4, /FOREIGN KEY\s*\(org_id,customer_id\) REFERENCES customers\(org_id,id\)/);
  assert.match(migration4, /FOREIGN KEY\(org_id,order_id\) REFERENCES orders\(org_id,id\)/);
  assert.match(migration4, /FOREIGN KEY\(org_id,product_id\) REFERENCES products\(org_id,id\)/);
});

test("migration runner sorts numbered SQL and rejects gaps or duplicate sequence numbers", () => {
  assert.deepEqual(validateMigrationFiles(["0002_first.sql", "0001_flat.sql", "meta"]), ["0001_flat.sql", "0002_first.sql"]);
  assert.throws(() => validateMigrationFiles(["0001_flat.sql", "0003_third.sql"]), /Expected migration 0002/);
  assert.throws(() => validateMigrationFiles(["0001_flat.sql", "0001_second.sql"]), /Expected migration 0002/);
  assert.throws(() => validateMigrationFiles(["meta"]), /No numbered SQL migrations/);
});

test("seed resolves a single selected active company from D1 membership without user-supplied IDs", async () => {
  const seed = await readFile(new URL("../scripts/seed-sales.mjs", import.meta.url), "utf8");
  assert.match(seed, /s\.activeOrganizationId/);
  assert.match(seed, /m\.organizationId = s\.activeOrganizationId/);
  assert.match(seed, /u\.email AS userEmail/);
  assert.match(seed, /process\.env\.SEED_USER_EMAIL/);
  assert.match(seed, /INSERT INTO staging\.flat_sales/);
  assert.match(seed, /target\.org_id=\$1 AND target\.sale_id=source\.sale_id/);
  assert.match(seed, /WHERE org_id=\$2/);
  assert.doesNotMatch(seed, /TARGET_ORG_ID|org_test_sales_demo/);
  const { organizationIdsForUserFromD1Output, resolveUserActiveOrganization } = await import("../scripts/seed-sales.mjs");
  const sessions = [{ results: [
    { userEmail: "signed-in@example.com", organizationId: "company-1" },
    { userEmail: "other@example.com", organizationId: "company-2" },
  ] }];
  assert.deepEqual(organizationIdsForUserFromD1Output(sessions, "signed-in@example.com"), ["company-1"]);
  assert.equal(resolveUserActiveOrganization(sessions, "signed-in@example.com"), "company-1");
  assert.throws(() => resolveUserActiveOrganization(sessions, "not-signed-in@example.com"), /No unexpired D1 session for SEED_USER_EMAIL/);
  assert.throws(() => resolveUserActiveOrganization([{ userEmail: "signed-in@example.com", organizationId: "company-1" }, { userEmail: "signed-in@example.com", organizationId: "company-2" }], "signed-in@example.com"), /More than one selected company/);
  assert.throws(() => resolveUserActiveOrganization(sessions, "not-an-email"), /Set SEED_USER_EMAIL/);
});

test("authenticated requests require selected-company claim and current D1 membership", async () => {
  const index = await readFile(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.match(index, /claims\.reference_id/);
  assert.match(index, /member\.user_id = \?1 AND member\.organization_id = \?2/);
  assert.match(index, /\.bind\(userId, claims\.reference_id\)/);
  const auth = await readFile(new URL("../src/auth.ts", import.meta.url), "utf8");
  assert.match(auth, /customAccessTokenClaims: \(\{ referenceId \}\)/);
  assert.match(auth, /consentReferenceId:/);
  assert.match(auth, /page: "\/select-company"/);
  const pages = await readFile(new URL("../src/auth-pages.ts", import.meta.url), "utf8");
  assert.match(pages, /export const selectCompanyPage/);
  assert.match(pages, /organization\/set-active/);
  assert.match(pages, /oauth2\/continue/);
  assert.match(index, /url\.pathname === "\/select-company"/);
});

test("MCP protocol handling uses the stateless SDK v2 handler behind existing Better Auth authorization", async () => {
  const index = await readFile(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.match(index, /import \{ McpServer \} from "@modelcontextprotocol\/server"/);
  assert.match(index, /import \{ createMcpHandler \} from "agents\/mcp\/server"/);
  assert.match(index, /requireMcpAuth\(/);
  assert.match(index, /createMcpHandler\(\(\) => createSalesMcpServer\(identity, env\)/);
  for (const name of ["describe_schema", "answer_business_question", "compare_designs"]) {
    assert.match(index, new RegExp(`server\\.registerTool\\("${name}"`));
  }
  assert.equal((index.match(/server\.registerTool\(/g) ?? []).length, 9);
  assert.match(index, /outputSchema: structuredObjectOutput/);
  assert.doesNotMatch(index, /rpc\.method === "initialize"|rpc\.method === "tools\/list"/);
  const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(packageJson.dependencies["@modelcontextprotocol/server"], "2.4.0");
});

test("historical sale price is stored on order_items and is independent of catalog price", async () => {
  const migration = await readFile(new URL("../db/migrations/0004_third_normal_form.sql", import.meta.url), "utf8");
  const itemDdl = migration.split("CREATE TABLE order_items (")[1].split("\n);")[0];
  assert.match(itemDdl, /unit_price numeric\(12,2\) NOT NULL CHECK\(unit_price >= 0\)/);
  assert.match(migration, /INSERT INTO order_items\(org_id,order_id,line_number,product_id,quantity,unit_price\)/);
  assert.doesNotMatch(migration, /TRIGGER|UPDATE order_items/i);
});
