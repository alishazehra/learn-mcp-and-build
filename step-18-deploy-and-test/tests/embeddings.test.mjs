import assert from "node:assert/strict";
import { test } from "node:test";
import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  deterministicTestEmbedding,
  embedTexts,
  validateEmbeddings,
  vectorLiteral,
} from "../src/embeddings.ts";

test("test embeddings are repeatable normalized vectors with the model dimension", () => {
  const first = deterministicTestEmbedding("keep medicine cold in storage");
  const second = deterministicTestEmbedding("keep medicine cold in storage");
  assert.deepEqual(first, second);
  assert.equal(first.length, EMBEDDING_DIMENSIONS);
  assert.ok(first.every(Number.isFinite));
  assert.ok(Math.abs(Math.sqrt(first.reduce((sum, value) => sum + value * value, 0)) - 1) < 1e-10);
});

test("test mode avoids Workers AI and batches every input deterministically", async () => {
  const runtime = { EMBEDDING_MODE: "test", AI: { async run() { assert.fail("test mode must not call Workers AI"); } } };
  const result = await embedTexts(runtime, ["cold storage", "office chair"]);
  assert.equal(result.length, 2);
  assert.deepEqual(result[0], deterministicTestEmbedding("cold storage"));
});

test("Workers AI generation uses BGE-M3 and validates the full 1,024-dimensional response", async () => {
  let received;
  const runtime = {
    AI: { async run(model, input) {
      received = { model, input };
      return { shape: [2, EMBEDDING_DIMENSIONS], data: [Array(EMBEDDING_DIMENSIONS).fill(0.25), Array(EMBEDDING_DIMENSIONS).fill(-0.25)] };
    } },
  };
  const vectors = await embedTexts(runtime, ["question", "passage"]);
  assert.deepEqual(received, { model: EMBEDDING_MODEL, input: { text: ["question", "passage"] } });
  assert.equal(vectors.length, 2);
  assert.equal(vectors[0].length, EMBEDDING_DIMENSIONS);
  assert.throws(() => validateEmbeddings({ data: [[1, 2]] }, 1), /exactly 1024 finite numbers/);
  assert.throws(() => validateEmbeddings({ data: [Array(EMBEDDING_DIMENSIONS).fill(Number.NaN)] }, 1), /finite numbers/);
});

test("vector literals reject wrong-sized or non-finite values", () => {
  assert.ok(vectorLiteral(Array(EMBEDDING_DIMENSIONS).fill(0)).startsWith("[0,0,"));
  assert.throws(() => vectorLiteral([1, 2]), /1024 finite numbers/);
  const invalid = Array(EMBEDDING_DIMENSIONS).fill(0);
  invalid[4] = Number.POSITIVE_INFINITY;
  assert.throws(() => vectorLiteral(invalid), /1,?024 finite numbers/);
});
