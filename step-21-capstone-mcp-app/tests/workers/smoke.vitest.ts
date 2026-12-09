import { env } from "cloudflare:workers";
import { expect, test } from "vitest";

test("the Workers runtime exposes this step's bindings", () => {
  expect(env.AUTH_DB).toBeDefined();
  expect(env.USER_STATE).toBeDefined();
  expect(env.COMPANY_USAGE).toBeDefined();
  expect(env.AI).toBeDefined();
  expect(env.IMPORT_QUEUE).toBeDefined();
});
