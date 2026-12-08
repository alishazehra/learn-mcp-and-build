import type { TenantContext, TenantRole } from "./tenant";

export type ToolPermission = Readonly<{ scope: "sales:read" | "sales:write" | "sales:admin"; role: TenantRole }>;

const read: ToolPermission = { scope: "sales:read", role: "member" };
const write: ToolPermission = { scope: "sales:write", role: "member" };
const admin: ToolPermission = { scope: "sales:admin", role: "admin" };

export const toolPermissions: Readonly<Record<string, ToolPermission>> = Object.freeze({
  getActiveCompany: read, listOrganizations: read, switchCompany: write,
  get_company_playbook: read, update_company_playbook: admin, get_sales_threshold: read,
  list_customers: read, listCustomers: read, list_products: read, listProducts: read,
  list_orders: read, listOrders: read, open_order_form: read,
  create_customer: write, create_product: write, find_products: read, search_sales_policy: read,
  get_sales_summary: read, get_sales_overview: read,
  get_my_plan: read, upgrade_plan: admin,
  add_policy_document: admin, create_order: write, list_recent_events: read, show_event_report: read,
  add_to_draft: write, view_draft: read, clear_draft: write, submit_draft: write,
  get_order: read, get_schema: read, list_company_members: admin,
  start_sales_report: write, generate_sales_report: write, confirm_sales_report_task: write,
  cancel_sales_report: write, get_report_status: read, approve_report: admin,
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
