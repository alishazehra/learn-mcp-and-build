import assert from "node:assert/strict";
import { test } from "node:test";
import { CACHE_TTL_SECONDS, invalidateSupplierCache, readThroughCache, settingsCacheKey, suppliersCacheKey } from "../src/cache.ts";

function memoryKv({ failGet = false, failPut = false, failList = false } = {}) {
  const values = new Map();
  const puts = [];
  return {
    values,
    puts,
    async get(key, type) {
      if (failGet) throw new Error("KV down");
      if (!values.has(key)) return null;
      const value = values.get(key);
      return type === "json" && typeof value === "string" ? JSON.parse(value) : value;
    },
    async put(key, value, options) {
      if (failPut) throw new Error("KV down");
      puts.push({ key, options });
      values.set(key, value);
    },
    async delete(key) { values.delete(key); },
    async list({ prefix }) {
      if (failList) throw new Error("KV down");
      return { keys: [...values.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name })) };
    },
  };
}

const alisha = { orgId: "org-alisha-traders" };
const lahore = { orgId: "org-lahore-distributors" };
const page = { limit: 20, offset: 0 };

test("a cache hit returns without calling Neon", async () => {
  const kv = memoryKv();
  let loads = 0;
  const load = async () => { loads += 1; return [{ id: "s1", name: "Pak Foods Supplier" }]; };
  const first = await readThroughCache({ CACHE: kv }, suppliersCacheKey(alisha, page), load);
  assert.equal(first.source, "neon");
  const second = await readThroughCache({ CACHE: kv }, suppliersCacheKey(alisha, page), load);
  assert.equal(second.source, "kv");
  assert.deepEqual(second.value, first.value);
  assert.equal(loads, 1);
});

test("a miss stores the value for five minutes", async () => {
  const kv = memoryKv();
  await readThroughCache({ CACHE: kv }, suppliersCacheKey(alisha, page), async () => ["a"]);
  assert.equal(CACHE_TTL_SECONDS, 300);
  assert.equal(kv.puts[0].options.expirationTtl, 300);
});

test("a KV failure still answers from Neon", async () => {
  for (const options of [{ failGet: true }, { failPut: true }]) {
    const kv = memoryKv(options);
    const answer = await readThroughCache({ CACHE: kv }, suppliersCacheKey(alisha, page), async () => [{ id: "s1" }]);
    assert.deepEqual(answer.value, [{ id: "s1" }]);
  }
});

test("one company's cache is never shown to another", async () => {
  const kv = memoryKv();
  assert.notEqual(suppliersCacheKey(alisha, page), suppliersCacheKey(lahore, page));
  await readThroughCache({ CACHE: kv }, suppliersCacheKey(alisha, page), async () => [{ name: "Pak Foods Supplier" }]);
  const lahoreAnswer = await readThroughCache({ CACHE: kv }, suppliersCacheKey(lahore, page), async () => [{ name: "Lahore Grains" }]);
  assert.equal(lahoreAnswer.source, "neon");
  assert.deepEqual(lahoreAnswer.value, [{ name: "Lahore Grains" }]);

  const alishaAgain = await readThroughCache({ CACHE: kv }, suppliersCacheKey(alisha, page), async () => {
    throw new Error("Alisha's value must come from her own cache");
  });
  assert.deepEqual(alishaAgain.value, [{ name: "Pak Foods Supplier" }]);
});

test("invalidating one company keeps the other company's cache", async () => {
  const kv = memoryKv();
  await readThroughCache({ CACHE: kv }, suppliersCacheKey(alisha, page), async () => ["a"]);
  await readThroughCache({ CACHE: kv }, suppliersCacheKey(lahore, page), async () => ["b"]);

  await invalidateSupplierCache({ CACHE: kv }, alisha);

  const alishaReloaded = await readThroughCache({ CACHE: kv }, suppliersCacheKey(alisha, page), async () => ["a2"]);
  assert.equal(alishaReloaded.source, "neon");
  assert.deepEqual(alishaReloaded.value, ["a2"]);

  const lahoreStillCached = await readThroughCache({ CACHE: kv }, suppliersCacheKey(lahore, page), async () => {
    throw new Error("Lahore's value must still be cached");
  });
  assert.equal(lahoreStillCached.source, "kv");
  assert.deepEqual(lahoreStillCached.value, ["b"]);
});

test("settings have their own tenant-scoped key", () => {
  assert.match(settingsCacheKey(alisha), /^org:/);
  assert.notEqual(settingsCacheKey(alisha), settingsCacheKey(lahore));
  assert.notEqual(settingsCacheKey(alisha), suppliersCacheKey(alisha, page));
});
