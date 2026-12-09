import { describe, expect, test } from "vitest";
import { requireScopes, requireToolPermission, toolPermissions } from "../../../src/security.ts";
import type { TenantContext } from "../../../src/tenant.ts";

const context = (role: "member" | "admin"): TenantContext => Object.freeze({
  orgId: "org-alisha-traders", orgName: "Alisha Traders", userId: "user-alisha", role,
  tier: "shared", plan: "shared", databaseMode: "shared", databaseBindingName: "SHARED_DB",
});
const staff = context("member");
const manager = context("admin");

describe("inventory tool permissions", () => {
  test.each([
    ["list_products"], ["get_stock_level"], ["list_suppliers"], ["list_purchase_orders"], ["get_my_plan"],
  ])("%s is a read tool", (name) => {
    expect(toolPermissions[name]).toEqual({ scope: "sales:read", role: "member" });
    expect(requireToolPermission({ scope: "mcp sales:read" }, staff, name)).toBeUndefined();
    expect(requireToolPermission({ scope: "mcp" }, staff, name)?.status).toBe(403);
  });

  test.each([
    ["update_stock"], ["create_purchase_order"], ["switchCompany"],
  ])("%s is a write tool", (name) => {
    expect(toolPermissions[name]).toEqual({ scope: "sales:write", role: "member" });
    expect(requireToolPermission({ scope: "mcp sales:write" }, staff, name)).toBeUndefined();
    expect(requireToolPermission({ scope: "mcp sales:read" }, staff, name)?.status).toBe(403);
  });

  test.each([
    ["approve_purchase_order"], ["upgrade_plan"],
  ])("%s needs the admin scope and the manager role", (name) => {
    expect(toolPermissions[name]).toEqual({ scope: "sales:admin", role: "admin" });
    expect(requireToolPermission({ scope: "mcp sales:admin" }, manager, name)).toBeUndefined();
    expect(requireToolPermission({ scope: "mcp sales:admin" }, staff, name)?.status).toBe(403);
    expect(requireToolPermission({ scope: "mcp sales:write" }, manager, name)?.status).toBe(403);
  });

  test("an unmapped tool stays denied and scope matching is exact", () => {
    expect(requireToolPermission({ scope: "mcp sales:read" }, staff, "not_a_registered_tool")?.status).toBe(403);
    expect(requireScopes("mcp sales:read", "sales:read")).toBe(true);
    expect(requireScopes("mcp sales:readonly", "sales:read")).toBe(false);
  });
});
