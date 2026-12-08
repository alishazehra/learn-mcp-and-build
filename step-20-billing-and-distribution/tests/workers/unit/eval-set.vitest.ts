import { describe, expect, test } from "vitest";
import evalSet from "../../../evals/prompts.json";

const prompts = evalSet.prompts;

describe("the eval set", () => {
  test("has 40 uniquely named prompts", () => {
    expect(prompts).toHaveLength(40);
    expect(new Set(prompts.map((prompt) => prompt.id)).size).toBe(40);
    expect(new Set(prompts.map((prompt) => prompt.prompt)).size).toBe(40);
  });

  test("covers every requested tool family", () => {
    const named = new Set(prompts.flatMap((prompt) => [
      prompt.expected.tool,
      ...(prompt.expected.acceptableTools ?? []),
    ]));
    for (const tool of [
      "list_customers", "list_products", "list_orders",
      "create_customer", "create_product", "create_order",
      "get_sales_summary", "get_sales_overview", "get_sales_threshold", "view_draft", "list_recent_events", "search_sales_policy",
      "add_to_draft", "view_draft", "submit_draft", "clear_draft",
      "generate_sales_report", "get_report_status", "approve_report", "cancel_sales_report",
    ]) {
      expect(named.has(tool), `the eval set should cover ${tool}`).toBe(true);
    }
  });

  test("keeps the overlap and safety traps", () => {
    expect(prompts.filter((prompt) => prompt.id.startsWith("overlap-"))).toHaveLength(5);
    expect(prompts.filter((prompt) => prompt.trap === "safety")).toHaveLength(3);
  });

  test("uses only served widget names and never expects a company or user argument", () => {
    const widgets = new Set(["kpiCard", "dataTable", "barChart", "orderForm", "salesReport"]);
    for (const prompt of prompts) {
      if (prompt.expected.widget) expect(widgets.has(prompt.expected.widget)).toBe(true);
      for (const key of Object.keys(prompt.expected.arguments ?? {})) {
        expect(evalSet.forbiddenArgumentKeys).not.toContain(key);
      }
    }
  });
});
