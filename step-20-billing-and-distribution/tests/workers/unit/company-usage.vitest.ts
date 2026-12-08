import { env } from "cloudflare:workers";
import { expect, test } from "vitest";
import { getCompanyUsageStub } from "../../../src/company-usage.ts";

test("twenty concurrent calls cannot pass a limit of ten", async () => {
  const stub = getCompanyUsageStub(env as never, "org-concurrency-test");
  const results = await Promise.all(Array.from({ length: 20 }, () => stub.consumeCall({ callsLimit: 10 })));
  expect(results.filter((result) => result.allowed)).toHaveLength(10);
  expect(results.filter((result) => !result.allowed)).toHaveLength(10);
  expect((await stub.peek()).calls).toBe(10);
});

test("report slots are limited separately and per company", async () => {
  const companyA = getCompanyUsageStub(env as never, "org-reports-a");
  const companyB = getCompanyUsageStub(env as never, "org-reports-b");
  for (let index = 0; index < 2; index += 1) {
    expect((await companyA.consumeReport({ reportsLimit: 2 })).allowed).toBe(true);
  }
  expect((await companyA.consumeReport({ reportsLimit: 2 })).allowed).toBe(false);
  expect((await companyB.consumeReport({ reportsLimit: 2 })).allowed).toBe(true);
  expect((await companyA.peek()).reports).toBe(2);
  expect((await companyB.peek()).reports).toBe(1);
});
