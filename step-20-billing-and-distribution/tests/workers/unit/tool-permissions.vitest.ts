import { describe, expect, test } from "vitest";
import { requireScopes, requireToolPermission, toolPermissions } from "../../../src/security.ts";
import type { TenantContext } from "../../../src/tenant.ts";

const member: TenantContext = Object.freeze({
  orgId: "org-a", orgName: "Company A", userId: "user-a", role: "member",
  tier: "shared", plan: "shared", databaseMode: "shared", databaseBindingName: "SHARED_DB",
});

// These were registered without a permission entry, so the default-deny path
// returned a 403 even to tokens that carried sales:read.
const previouslyUnmapped = ["get_sales_summary", "get_sales_overview", "list_orders", "listOrders", "open_order_form"] as const;

describe("every tool has a permission entry", () => {
  test.each(previouslyUnmapped)("%s is a read tool allowed with sales:read", (name) => {
    expect(toolPermissions[name]).toEqual({ scope: "sales:read", role: "member" });
    expect(requireToolPermission({ scope: "mcp sales:read" }, member, name)).toBeUndefined();
  });

  test.each(previouslyUnmapped)("%s is denied without sales:read", (name) => {
    const denied = requireToolPermission({ scope: "mcp" }, member, name);
    expect(denied?.status).toBe(403);
    expect(denied?.headers.get("www-authenticate")).toContain("sales:read");
  });

  test("scope matching is exact, and an unmapped tool stays denied", () => {
    expect(requireScopes("mcp sales:read", "sales:read")).toBe(true);
    expect(requireScopes("mcp sales:readonly", "sales:read")).toBe(false);
    expect(requireToolPermission({ scope: "mcp sales:read" }, member, "not_a_registered_tool")?.status).toBe(403);
  });
});
