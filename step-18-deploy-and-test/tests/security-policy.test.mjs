import assert from "node:assert/strict";
import { test } from "node:test";
import { requireScopes, requireToolPermission, toolPermissions } from "../src/security.ts";

const member = { role: "member" };
const admin = { role: "admin" };

test("every registered permission declares a scope and a database role", () => {
  assert.ok(Object.keys(toolPermissions).length >= 30);
  for (const permission of Object.values(toolPermissions)) {
    assert.match(permission.scope, /^sales:(read|write|admin)$/);
    assert.ok(["member", "admin"].includes(permission.role));
  }
});

test("tool scope checks require exact granted scope membership", () => {
  assert.equal(requireScopes("mcp sales:read sales:write", "sales:write"), true);
  assert.equal(requireScopes("mcp sales:read", "sales:write"), false);
  assert.equal(requireScopes(undefined, "sales:read"), false);
});

test("read and write permissions require scopes; admin tools also require current database admin role", () => {
  assert.equal(requireToolPermission({ scope: "sales:read" }, member, "list_recent_events"), undefined);
  assert.equal(requireToolPermission({ scope: "sales:read" }, member, "create_order")?.status, 403);
  assert.equal(requireToolPermission({ scope: "sales:admin" }, member, "approve_report")?.status, 403);
  assert.equal(requireToolPermission({ scope: "sales:admin" }, admin, "approve_report"), undefined);
  assert.equal(requireToolPermission({ scope: "sales:read" }, member, "unregistered_tool")?.status, 403);
});
