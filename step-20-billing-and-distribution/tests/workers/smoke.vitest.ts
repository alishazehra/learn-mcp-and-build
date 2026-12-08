import { env } from "cloudflare:workers";
import { expect, test } from "vitest";

test("the Workers runtime exposes this step's bindings", () => {
  expect(env.AUTH_DB).toBeDefined();
  expect(env.USER_STATE).toBeDefined();
  expect(env.SALES_REPORTS).toBeDefined();
  expect(env.BUSINESS_EVENTS).toBeDefined();
});
