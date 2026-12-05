import assert from "node:assert/strict";
import { test } from "node:test";
import { buildFindProductsQuery, buildSearchPolicyQuery } from "../src/db/semantic-search.ts";
import { addPolicyDocumentInput, replacePolicyDocumentForTenant, splitPolicyRules } from "../src/db/policy-documents.ts";
import { EMBEDDING_DIMENSIONS } from "../src/embeddings.ts";

const vector = Array(EMBEDDING_DIMENSIONS).fill(0);
vector[0] = 1;

test("product and policy vector queries bind the resolved tenant before the vector", () => {
  const products = buildFindProductsQuery("tenant-a", vector, 4);
  assert.match(products.text, /WHERE org_id = \$1 AND description_embedding IS NOT NULL/);
  assert.match(products.text, /description_embedding <=> \$2::vector/);
  assert.equal(products.values[0], "tenant-a");
  assert.equal(products.values[1], `[${vector.join(",")}]`);

  const policies = buildSearchPolicyQuery("tenant-a", vector);
  assert.match(policies.text, /WHERE passages\.org_id = \$1\s+AND documents\.org_id = \$1/);
  assert.match(policies.text, /passages\.embedding <=> \$2::vector/);
  assert.equal(policies.values[0], "tenant-a");
  assert.equal(policies.values[2], 3);
  assert.throws(() => buildFindProductsQuery("tenant-a", vector, 6), /between 1 and 5/);
});

test("policy rules keep their source line numbers and enforce document limits", () => {
  assert.deepEqual(splitPolicyRules("\n1. Discounts require approval.\n\n2. Opened items cannot be returned."), [
    { line: 2, content: "1. Discounts require approval." },
    { line: 4, content: "2. Opened items cannot be returned." },
  ]);
  assert.throws(() => splitPolicyRules("  \n \n"), /at least one rule/);
  assert.throws(() => splitPolicyRules(`${"x".repeat(1_201)}`), /1,200 characters/);
  assert.throws(() => splitPolicyRules(Array(102).fill("rule").join("\n")), /100 rules/);
  assert.equal(addPolicyDocumentInput.safeParse({ name: "Returns", content: "Rule one", orgId: "tenant-b" }).success, false);
});

test("replacing a policy writes only under the resolved tenant and stores vectors in one transaction", async () => {
  const calls = [];
  const client = {
    async query(sql, values = []) {
      calls.push({ sql: sql.replace(/\s+/g, " ").trim(), values });
      if (sql.includes("RETURNING id")) return { rows: [{ id: "doc-1" }] };
      return { rows: [], rowCount: 1 };
    },
  };
  const passages = [{ line: 3, content: "Discounts over ten percent require approval." }];
  const saved = await replacePolicyDocumentForTenant(client, "tenant-a", "Discounts", passages, [vector]);
  assert.deepEqual(saved, { documentId: "doc-1", passageCount: 1 });
  assert.match(calls[0].sql, /DELETE FROM policy_documents WHERE org_id = \$1 AND name = \$2/);
  assert.deepEqual(calls[0].values, ["tenant-a", "Discounts"]);
  assert.deepEqual(calls[2].values.slice(0, 4), ["tenant-a", "doc-1", 3, passages[0].content]);
  await assert.rejects(() => replacePolicyDocumentForTenant(client, "tenant-a", "bad", passages, [[1, 2]]), /1024 finite numbers/);
});
