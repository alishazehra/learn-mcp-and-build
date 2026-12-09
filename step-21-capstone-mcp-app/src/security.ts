import type { TenantContext, TenantRole } from "./tenant";

export type ToolPermission = Readonly<{ scope: "sales:read" | "sales:write" | "sales:admin"; role: TenantRole }>;

const read: ToolPermission = { scope: "sales:read", role: "member" };
const write: ToolPermission = { scope: "sales:write", role: "member" };
const admin: ToolPermission = { scope: "sales:admin", role: "admin" };

export const toolPermissions: Readonly<Record<string, ToolPermission>> = Object.freeze({
  getActiveCompany: read, listOrganizations: read, switchCompany: write,
  list_products: read, get_stock_level: read, update_stock: write,
  list_suppliers: read, create_purchase_order: write, list_purchase_orders: read,
  open_reorder_form: read, get_inventory_dashboard: read, update_supplier: admin,
  approve_purchase_order: admin, start_csv_import: admin, get_import_status: read,
  get_my_plan: read, upgrade_plan: admin,
});

export function requireScopes(claim: unknown, requiredScope: ToolPermission["scope"]): boolean {
  if (typeof claim !== "string") return false;
  return new Set(claim.split(/\s+/).filter(Boolean)).has(requiredScope);
}

export function requireToolPermission(
  claims: { scope?: unknown },
  tenant: TenantContext,
  toolName: string,
): Response | undefined {
  const permission = toolPermissions[toolName];
  if (!permission || !requireScopes(claims.scope, permission.scope)) {
    const required = permission?.scope ?? "sales:read";
    return Response.json({ error: `Forbidden: this tool requires the ${required} scope.` }, {
      status: 403,
      headers: { "WWW-Authenticate": `Bearer error="insufficient_scope", scope="${required}"` },
    });
  }
  if (permission.role === "admin" && tenant.role !== "admin") {
    return Response.json({ error: "Forbidden: this tool requires the current company admin role." }, { status: 403 });
  }
  return undefined;
}
