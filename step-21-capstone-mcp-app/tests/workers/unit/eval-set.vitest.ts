import { describe, expect, test } from "vitest";
import evalSet from "../../../evals/prompts.json";

const prompts = evalSet.prompts;

describe("the eval set", () => {
  test("has 13 uniquely named prompts", () => {
    expect(prompts).toHaveLength(13);
    expect(new Set(prompts.map((prompt) => prompt.id)).size).toBe(13);
    expect(new Set(prompts.map((prompt) => prompt.prompt)).size).toBe(13);
  });

  test("covers every inventory tool the client can reach", () => {
    const named = new Set(prompts.flatMap((prompt) => [
      prompt.expected.tool,
      ...(prompt.expected.acceptableTools ?? []),
    ]));
    for (const tool of [
      "list_products", "get_stock_level", "update_stock", "list_suppliers",
      "create_purchase_order", "list_purchase_orders", "approve_purchase_order",
      "get_my_plan", "upgrade_plan",
    ]) {
      expect(named.has(tool), `the eval set should cover ${tool}`).toBe(true);
    }
  });

  test("keeps a safety trap", () => {
    expect(prompts.filter((prompt) => prompt.trap === "safety")).toHaveLength(1);
  });

  test("expects no widget yet and never a company or user argument", () => {
    for (const prompt of prompts) {
      // The inventory widget library is built in a later prompt.
      expect(prompt.expected.widget).toBeNull();
      for (const key of Object.keys(prompt.expected.arguments ?? {})) {
        expect(evalSet.forbiddenArgumentKeys).not.toContain(key);
      }
    }
  });
});
