import { requireMcpAuth } from "@better-auth/mcp";
import { inputRequired, McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { createAuth } from "./auth";
import { logMcpAuthentication, withOAuthDiagnostics } from "./auth-logging";
import { consentPage, plansPage, selectCompanyPage, signInPage } from "./auth-pages";
import type { QueryClient } from "./db";
import { activeCompanyDetails, createTenantEnvelope, hasTenantRole, listOrganizationsForUser, resolveTenantOrForbidden, switchCompanyForSession, type TenantContext } from "./tenant";
import { withTenantDatabase } from "./tenant-router";
import type { Env } from "./env";
import { toolInputSchemas } from "./tenant-inputs";
import { mcpAppServerCapabilities, registerWidgetResources, widgetUris } from "./widgets/register";
import { createTenantSkillsExtension } from "./skills";
import { embedTexts } from "./embeddings";
import { requireToolPermission } from "./security";
import { createConfirmationCodec, confirmationInputFields, digestConfirmationArguments, requireDestructiveConfirmation, withoutConfirmationFields, type ConfirmationPayload } from "./destructive-confirmation";
import { getUserStateStub } from "./user-state";
import { markUntrustedBusinessData } from "./untrusted-data";
import { installToolAudit } from "./tool-audit";
import { addMcpCorsHeaders, handleMcpPreflight, useRootProtectedResourceChallenge } from "./mcp-http";
import { normalizeOAuthPath, withRequiredSalesScopes } from "./oauth-path";
import { createCheckoutSession, handleStripeWebhook, supportsUrlElicitation } from "./billing";
import { getCompanyPlan, getPlan, getSubscription, latestOpenCheckoutSession, listPlans, recordCheckoutSession, type PlanRow } from "./db/billing";
import { getCompanyUsageStub } from "./company-usage";
import { readThroughCache, invalidateSupplierCache, suppliersCacheKey, settingsCacheKey } from "./cache";
import { createPurchaseOrder, decidePurchaseOrder, getCompanySettings, getStockLevel, listProductsWithStock, listPurchaseOrders, listSuppliers, purchaseOrderTotal, recordStockMovement, requiresManagerApproval, updateSupplier } from "./db/inventory";
import { importPriceListRows } from "./db/imports";
import { readImportJob } from "./import-jobs";
import { consumeImportQueue, startCsvImport, type ImportMessage } from "./import-queue";

export { UserState } from "./user-state";
export { CompanyUsage } from "./company-usage";

type Output = Record<string, unknown>;
type JsonRpcRequest = { jsonrpc?: string; id?: string | number | null; method?: string; params?: unknown };

function withApiKeyBearerFallback(request: Request): Request {
  if (request.headers.get("authorization")?.trim()) return request;
  const apiKey = request.headers.get("x-api-key")?.trim();
  if (!apiKey) return request;

  const headers = new Headers(request.headers);
  headers.set("authorization", /^Bearer\s+/i.test(apiKey) ? apiKey : `Bearer ${apiKey}`);
  return new Request(request.clone() as unknown as Request, { headers });
}

const outputSchema = z.record(z.string(), z.unknown());
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true } as const;
const writeAction = { readOnlyHint: false, destructiveHint: true, idempotentHint: false } as const;

function result(output: Output, resourceUri?: string) {
  const markedOutput = markUntrustedBusinessData(output);
  const toolResult = {
    content: [{ type: "text" as const, text: JSON.stringify(markedOutput, null, 2) }],
    structuredContent: markedOutput,
  };
  return resourceUri ? {
    ...toolResult,
    _meta: { ui: { resourceUri }, "ui/resourceUri": resourceUri },
  } : toolResult;
}

function failure(message: string) {
  return {
    ...result({ error: message }),
    isError: true,
  };
}

/**
 * URL-mode elicitation sends the user to Stripe's page so card details never
 * pass through the chat. Clients without URL support get the plain link.
 */
function upgradeResponse(
  server: McpServer,
  context: ServerContext,
  url: string,
  plan: PlanRow,
  requestState: string,
) {
  if (supportsUrlElicitation(server, context)) {
    return inputRequired({
      inputRequests: {
        upgrade_plan: inputRequired.elicitUrl({
          message: `Open Stripe Checkout to upgrade to the ${plan.name} plan ($${(plan.priceCents / 100).toFixed(2)}/month). Payment happens on Stripe's page.`,
          url,
        }),
      },
      requestState,
    });
  }
  return result({
    plan: plan.name,
    checkoutUrl: url,
    message: `Open this link to upgrade to ${plan.name}: ${url}`,
  });
}

async function inCompany<T>(tenant: TenantContext, env: Env, run: (client: QueryClient) => Promise<T>): Promise<T> {
  return withTenantDatabase(env, tenant, run);
}

const billingExemptTools = new Set(["get_my_plan", "upgrade_plan"]);

function toolErrorResult(requestId: unknown, message: string, output: Output): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id: requestId ?? null,
    result: {
      content: [{ type: "text" as const, text: message }],
      structuredContent: markUntrustedBusinessData(output),
      isError: true,
    },
  };
}

/**
 * Company-wide plan and usage gate. Runs after the tool name and tenant are
 * known and before any tool handler. get_my_plan and upgrade_plan stay
 * available so a company at its limit can still see the plan and pay.
 */
async function usageGate(env: Env, tenant: TenantContext, toolName: string, requestId: unknown): Promise<Response | undefined> {
  if (billingExemptTools.has(toolName)) return undefined;
  try {
    const plan = await inCompany(tenant, env, (client) => getCompanyPlan(client, tenant.orgId));
    if (!plan) return undefined;
    const usage = getCompanyUsageStub(env, tenant.orgId);

    let seats = 0;
    try {
      const row = await env.AUTH_DB.prepare("SELECT count(*) AS n FROM member WHERE organizationId = ?1")
        .bind(tenant.orgId).first<{ n: number }>();
      seats = Number(row?.n ?? 0);
    } catch {
      seats = 0;
    }

    let reason: string | undefined;
    if (seats > plan.userLimit) {
      reason = `This company has ${seats} users but the ${plan.name} plan allows ${plan.userLimit}.`;
    } else {
      const call = await usage.consumeCall({ callsLimit: plan.toolCallsLimit });
      if (!call.allowed) {
        reason = `You have used all ${plan.toolCallsLimit} tool calls on the ${plan.name} plan this month.`;
      } else if (toolName === "generate_sales_report" || toolName === "start_sales_report") {
        const report = await usage.checkReport({ reportsLimit: plan.reportsLimit });
        if (!report.allowed) reason = `You have used all ${plan.reportsLimit} sales reports on the ${plan.name} plan this month.`;
      }
    }
    if (!reason) return undefined;

    const upgradeUrl = `${env.BETTER_AUTH_URL}/plans`;
    const message = `${reason} Upgrade at ${upgradeUrl}, or ask me to upgrade to Pro or Team. Limits reset on the first of next month (UTC).`;
    return Response.json(toolErrorResult(requestId, message, {
      error: reason,
      upgradeUrl,
      plan: plan.code,
      toolCallsLimit: plan.toolCallsLimit,
      reportsLimit: plan.reportsLimit,
      userLimit: plan.userLimit,
    }));
  } catch (error) {
    // A missing billing table or an unavailable usage object must never block
    // the tools. Limits resume as soon as the check can run again.
    console.error({ event: "usage_gate_unavailable", reason: error instanceof Error ? error.name.slice(0, 64) : "unknown" });
    return undefined;
  }
}

async function writeLimitError(tenant: TenantContext, env: Env): Promise<string | undefined> {
  const limit = await getUserStateStub(env, tenant.orgId, tenant.userId).consumeWrite();
  return limit.allowed ? undefined :
    `RATE_LIMITED: try again after ${limit.retryAfterSeconds} seconds / at ${new Date(limit.retryAt).toISOString()}; retrying sooner won't work.`;
}

function registerInventoryTools(
  server: McpServer,
  tenant: TenantContext,
  env: Env,
  confirmationCodec: ReturnType<typeof createConfirmationCodec>,
): void {
  server.registerTool("getActiveCompany", {
    title: "Get active company",
    description: "Show the company, role, plan and database mode selected by this verified connection.",
    inputSchema: toolInputSchemas.getActiveCompany,
    outputSchema,
    annotations: readOnly,
  }, async () => result(activeCompanyDetails(tenant)));

  server.registerTool("listOrganizations", {
    title: "List organizations",
    description: "List all companies the signed-in user belongs to. Use getActiveCompany to see the company selected for this connection.",
    inputSchema: toolInputSchemas.listOrganizations,
    outputSchema,
    annotations: readOnly,
  }, async () => {
    try {
      return result({ organizations: await listOrganizationsForUser(tenant.userId, env.AUTH_DB) });
    } catch {
      return failure("Could not list your companies. Retry the request.");
    }
  });

  server.registerTool("switchCompany", {
    title: "Switch active company",
    description: "Switch this connection to a company you belong to. Supply its exact name or organization ID; future tools will use that company's database.",
    inputSchema: toolInputSchemas.switchCompany,
    outputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  }, async ({ org_id_or_name }) => {
    const limited = await writeLimitError(tenant, env);
    if (limited) return failure(limited);
    try {
      const company = await switchCompanyForSession(tenant.userId, tenant.sessionId, org_id_or_name, env.AUTH_DB);
      return result({ activeCompany: company, message: "Company switched. Subsequent tool calls will use this company." });
    } catch (error) {
      return failure(error instanceof Error ? error.message : "Could not switch companies. Retry the request.");
    }
  });

  registerAppTool(server, "list_products", {
    title: "List products and stock",
    description: "Show this company's products with on-hand stock, reorder point and a low-stock flag as a stock table. Use for 'show stock', 'what is low' or a stock check. Search by product name or SKU. Use get_stock_level for one product's movements.",
    inputSchema: toolInputSchemas.list_products,
    outputSchema,
    annotations: readOnly,
    _meta: { ui: { resourceUri: widgetUris.stockTable } },
  }, async ({ search, limit, offset }) => {
    try {
      const products = await inCompany(tenant, env, (client) =>
        listProductsWithStock(client, tenant.orgId, { search, limit: limit ?? 20, offset: offset ?? 0 }));
      return result({
        view: { kind: "table", title: search ? `Products matching "${search}"` : "Products and stock" },
        products,
        columns: [
          { key: "name", label: "Product" },
          { key: "sku", label: "SKU" },
          { key: "onHand", label: "On hand", format: "integer", align: "end" },
          { key: "reorderPoint", label: "Reorder at", format: "integer", align: "end" },
          { key: "unitPrice", label: "Price", format: "currency", align: "end" },
          { key: "lowStock", label: "Low stock" },
        ],
        rows: products,
      });
    } catch {
      return failure("Could not read products. Retry the request.");
    }
  });

  server.registerTool("get_stock_level", {
    title: "Get one product's stock",
    description: "Show one product's on-hand stock, reorder point and its ten latest stock movements.",
    inputSchema: toolInputSchemas.get_stock_level,
    outputSchema,
    annotations: readOnly,
  }, async ({ productId }) => {
    try {
      const stock = await inCompany(tenant, env, (client) => getStockLevel(client, tenant.orgId, productId));
      if (!stock) return failure("Product was not found in this company.");
      return result({ view: { kind: "table", title: `Stock: ${stock.name}` }, ...stock });
    } catch {
      return failure("Could not read this product's stock. Retry the request.");
    }
  });

  server.registerTool("update_stock", {
    title: "Adjust stock",
    description: "Record a stock movement (sale, damage, return, count or adjustment) for one product. Positive adds stock, negative removes it. Requires typed confirmation.",
    inputSchema: toolInputSchemas.update_stock,
    outputSchema,
    annotations: writeAction,
  }, async (input, context) => {
    const parsed = toolInputSchemas.update_stock.safeParse(withoutConfirmationFields(input));
    if (!parsed.success) return failure("Provide a product ID, a non-zero quantity change and a reason.");
    const confirmation = await requireDestructiveConfirmation({
      server, context, codec: confirmationCodec, tenant, toolName: "update_stock",
      arguments: parsed.data, phrase: "UPDATE", summary: `Adjust stock for product ${parsed.data.productId} by ${parsed.data.quantityDelta}`,
      confirmationToken: input.confirmation_token, confirmation: input.confirmation,
    });
    if (!confirmation.confirmed) return confirmation.response;
    const limited = await writeLimitError(tenant, env);
    if (limited) return failure(limited);
    try {
      const movement = await inCompany(tenant, env, (client) => recordStockMovement(client, tenant.orgId, {
        ...parsed.data, note: parsed.data.note, userId: tenant.userId,
      }));
      const stock = await inCompany(tenant, env, (client) => getStockLevel(client, tenant.orgId, parsed.data.productId));
      return result({ view: { kind: "table", title: "Stock updated" }, movement, stock });
    } catch (error) {
      return failure(error instanceof Error ? error.message : "Could not update stock. Retry the request.");
    }
  });

  server.registerTool("list_suppliers", {
    title: "List suppliers",
    description: "Show this company's suppliers with contact and payment terms. Use a returned supplier ID when creating a purchase order.",
    inputSchema: toolInputSchemas.list_suppliers,
    outputSchema,
    annotations: readOnly,
  }, async ({ limit, offset }) => {
    try {
      const page = { limit: limit ?? 20, offset: offset ?? 0 };
      const { value: suppliers, source } = await readThroughCache(env, suppliersCacheKey(tenant, page), () =>
        inCompany(tenant, env, (client) => listSuppliers(client, tenant.orgId, page)));
      return result({
        view: { kind: "table", title: "Suppliers" },
        suppliers,
        cache: source,
        columns: [
          { key: "name", label: "Supplier" },
          { key: "email", label: "Email" },
          { key: "phone", label: "Phone" },
          { key: "paymentTermsDays", label: "Terms (days)", format: "integer", align: "end" },
        ],
        rows: suppliers,
      });
    } catch {
      return failure("Could not read suppliers. Retry the request.");
    }
  });

  server.registerTool("create_purchase_order", {
    title: "Create a purchase order",
    description: "Create a purchase order for one supplier. Totals of $500 or less are created directly by staff; above $500 the order waits for manager approval. Returns the order and its total.",
    inputSchema: toolInputSchemas.create_purchase_order,
    outputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  }, async ({ supplierId, items }) => {
    const limited = await writeLimitError(tenant, env);
    if (limited) return failure(limited);
    const total = purchaseOrderTotal(items.map((item) => ({ quantity: item.quantity, unitCost: item.unitCost })));
    const needsApproval = requiresManagerApproval(total) && !hasTenantRole(tenant, "admin");
    try {
      const order = await inCompany(tenant, env, (client) => createPurchaseOrder(client, tenant.orgId, {
        supplierId, items, userId: tenant.userId,
        status: needsApproval ? "pending_approval" : "approved",
      }));
      return result({
        view: { kind: "report", title: `Purchase order ${String(order.id).slice(0, 8)}` },
        ...order,
        requiresApproval: needsApproval,
        message: needsApproval
          ? `The total is $${total.toFixed(2)}, above $500, so a manager must approve it.`
          : `Created for $${total.toFixed(2)}.`,
      });
    } catch (error) {
      return failure(error instanceof Error ? error.message : "Could not create the purchase order. Retry the request.");
    }
  });

  registerAppTool(server, "list_purchase_orders", {
    title: "List purchase orders",
    description: "Show this company's purchase orders with supplier, status and total, newest first, as purchase-order cards. Use for 'show POs', 'what did we order' or 'is my order approved'.",
    inputSchema: toolInputSchemas.list_purchase_orders,
    outputSchema,
    annotations: readOnly,
    _meta: { ui: { resourceUri: widgetUris.purchaseOrderCard } },
  }, async ({ limit }) => {
    try {
      const orders = await inCompany(tenant, env, (client) => listPurchaseOrders(client, tenant.orgId, { limit: limit ?? 20 }));
      return result({
        view: { kind: "table", title: "Purchase orders" },
        purchaseOrders: orders,
        canDecide: hasTenantRole(tenant, "admin"),
        columns: [
          { key: "supplierName", label: "Supplier" },
          { key: "status", label: "Status" },
          { key: "total", label: "Total", format: "currency", align: "end" },
          { key: "createdAt", label: "Created", format: "date" },
        ],
        rows: orders,
      });
    } catch {
      return failure("Could not read purchase orders. Retry the request.");
    }
  });

  server.registerTool("approve_purchase_order", {
    title: "Approve or reject a purchase order",
    description: "Manager only: approve or reject a purchase order that is waiting for approval. Requires typed confirmation.",
    inputSchema: toolInputSchemas.approve_purchase_order,
    outputSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  }, async (input, context) => {
    if (!hasTenantRole(tenant, "admin")) return failure("Forbidden: only a company manager can approve purchase orders.");
    const parsed = toolInputSchemas.approve_purchase_order.safeParse(withoutConfirmationFields(input));
    if (!parsed.success) return failure("Provide a purchase order ID and a decision.");
    const confirmation = await requireDestructiveConfirmation({
      server, context, codec: confirmationCodec, tenant, toolName: "approve_purchase_order",
      arguments: parsed.data, phrase: "DECIDE",
      summary: `${parsed.data.decision === "approved" ? "Approve" : "Reject"} purchase order ${parsed.data.purchaseOrderId}`,
      confirmationToken: input.confirmation_token, confirmation: input.confirmation,
    });
    if (!confirmation.confirmed) return confirmation.response;
    try {
      const decided = await inCompany(tenant, env, (client) => decidePurchaseOrder(client, tenant.orgId, {
        purchaseOrderId: parsed.data.purchaseOrderId, decision: parsed.data.decision, managerId: tenant.userId,
      }));
      if (!decided) return failure("Purchase order was not found or is not waiting for approval.");
      return result({ view: { kind: "report", title: "Purchase order decision" }, ...decided });
    } catch {
      return failure("Could not update the purchase order. Retry the request.");
    }
  });

  registerAppTool(server, "open_reorder_form", {
    title: "Open the reorder form",
    description: "Open the reorder form when the user wants to reorder or says something is low or out of stock. The form loads this company's products and suppliers and creates a purchase order.",
    inputSchema: toolInputSchemas.open_reorder_form,
    outputSchema,
    annotations: readOnly,
    _meta: { ui: { resourceUri: widgetUris.reorderForm } },
  }, async () => result({ view: { kind: "form", title: "Reorder stock" }, form: "reorder" }, widgetUris.reorderForm));

  registerAppTool(server, "get_inventory_dashboard", {
    title: "Inventory dashboard",
    description: "Show the inventory dashboard as KPI cards: total products, low-stock count, open purchase orders and the value of stock on hand. Use for 'dashboard', 'overview', 'summary' or 'how is the stockroom doing'.",
    inputSchema: toolInputSchemas.get_inventory_dashboard,
    outputSchema,
    annotations: readOnly,
    _meta: { ui: { resourceUri: widgetUris.kpiDashboard } },
  }, async () => {
    try {
      const data = await inCompany(tenant, env, async (client) => ({
        products: await listProductsWithStock(client, tenant.orgId, { limit: 1000, offset: 0 }),
        purchaseOrders: await listPurchaseOrders(client, tenant.orgId, { limit: 100 }),
      }));
      const settings = await readThroughCache(env, settingsCacheKey(tenant), () =>
        inCompany(tenant, env, (client) => getCompanySettings(client, tenant.orgId)));
      const lowStock = data.products.filter((product) => product.lowStock);
      const openPurchaseOrders = data.purchaseOrders.filter((order) =>
        !["received", "cancelled", "rejected"].includes(String(order.status)));
      const stockValue = Number(data.products
        .reduce((sum, product) => sum + product.onHand * product.unitPrice, 0).toFixed(2));
      return result({
        view: { kind: "kpi", title: "Inventory dashboard" },
        settings: settings.value,
        settingsSource: settings.source,
        totals: {
          products: data.products.length,
          lowStock: lowStock.length,
          openPurchaseOrders: openPurchaseOrders.length,
          stockValue,
        },
        kpis: [
          { id: "products", label: "Products", value: data.products.length, format: "integer" },
          { id: "lowStock", label: "Low stock", value: lowStock.length, format: "integer", tone: lowStock.length ? "warn" : "neutral" },
          { id: "openPurchaseOrders", label: "Open POs", value: openPurchaseOrders.length, format: "integer" },
          { id: "stockValue", label: "Stock value", value: stockValue, format: "currency" },
        ],
      }, widgetUris.kpiDashboard);
    } catch {
      return failure("Could not build the inventory dashboard. Retry the request.");
    }
  });

  server.registerTool("update_supplier", {
    title: "Update a supplier",
    description: "Manager only: update a supplier's name, contact details, payment terms or notes. The supplier cache is refreshed afterwards.",
    inputSchema: toolInputSchemas.update_supplier,
    outputSchema,
    annotations: writeAction,
  }, async (input) => {
    if (!hasTenantRole(tenant, "admin")) return failure("Forbidden: only a company manager can update suppliers.");
    const limited = await writeLimitError(tenant, env);
    if (limited) return failure(limited);
    try {
      const supplier = await inCompany(tenant, env, (client) => updateSupplier(client, tenant.orgId, input));
      if (!supplier) return failure("Supplier was not found in this company.");
      await invalidateSupplierCache(env, tenant);
      return result({ view: { kind: "table", title: "Supplier updated" }, supplier });
    } catch {
      return failure("Could not update the supplier. Retry the request.");
    }
  });

  server.registerTool("start_csv_import", {
    title: "Import a supplier price list",
    description: "Manager only: import a CSV price list in the background. The header must be supplier_sku,product_name,price,stock_qty. Returns a job ID immediately; use get_import_status to see the result. Rows that fail are skipped and reported, never fatal.",
    inputSchema: toolInputSchemas.start_csv_import,
    outputSchema,
    annotations: writeAction,
  }, async ({ csv }) => {
    if (!hasTenantRole(tenant, "admin")) return failure("Forbidden: only a company manager can import price lists.");
    const limited = await writeLimitError(tenant, env);
    if (limited) return failure(limited);
    const started = await startCsvImport({
      jobs: env,
      queue: env.IMPORT_QUEUE,
      orgId: tenant.orgId,
      userId: tenant.userId,
      csv,
      runDirect: (rows) => inCompany(tenant, env, (client) =>
        importPriceListRows(client, tenant.orgId, tenant.userId, rows)),
    });
    if (!started.ok) return failure(started.error);
    return result({
      view: { kind: "report", title: "Price list import" },
      jobId: started.jobId,
      status: started.mode === "queued" ? "queued" : "complete",
      ...(started.summary ? { summary: started.summary, imported: started.imported, failed: started.failed } : {}),
      message: started.mode === "queued"
        ? "Import queued. Ask for its status with this job ID to see the result."
        : "The queue was unavailable, so this small CSV was imported directly.",
    });
  });

  server.registerTool("get_import_status", {
    title: "Get an import's status",
    description: "Check a CSV import started with start_csv_import in this company: queued, running, complete with imported and failed row counts and reasons, or failed.",
    inputSchema: toolInputSchemas.get_import_status,
    outputSchema,
    annotations: readOnly,
  }, async ({ jobId }) => {
    const job = await readImportJob(env, tenant, jobId);
    if (!job) return failure("Import job was not found in this company.");
    return result({ view: { kind: "report", title: "Import status" }, ...job });
  });

  server.registerTool("get_my_plan", {
    title: "My plan",
    description: "Show this company's current plan, its monthly limits and allowed seats, and the usage so far this month. The server enforces the plan on every tool call; this tool only reports it. Payment is never taken here.",
    inputSchema: toolInputSchemas.get_my_plan,
    outputSchema,
    annotations: readOnly,
  }, async () => {
    try {
      const { plans, subscription } = await inCompany(tenant, env, async (client) => ({
        plans: await listPlans(client),
        subscription: await getSubscription(client, tenant.orgId),
      }));
      const current = plans.find((plan) => plan.code === (subscription?.planCode ?? "free")) ?? plans[0];
      const usage = await getCompanyUsageStub(env, tenant.orgId).peek();
      return result({
        view: { kind: "kpi", title: "Plan and usage" },
        currentPlan: current ? {
          code: current.code, name: current.name, price: current.priceCents / 100,
          toolCallsLimit: current.toolCallsLimit, reportsLimit: current.reportsLimit, userLimit: current.userLimit,
        } : null,
        usage,
        status: subscription?.status ?? "none",
        currentPeriodEnd: subscription?.currentPeriodEnd ?? null,
        plans: plans.map((plan) => ({
          code: plan.code, name: plan.name, price: plan.priceCents / 100,
          toolCallsLimit: plan.toolCallsLimit, reportsLimit: plan.reportsLimit, userLimit: plan.userLimit,
        })),
        kpis: current ? [
          { id: "plan", label: "Plan", value: current.name, format: "text" },
          { id: "calls", label: "Calls this month", value: current.toolCallsLimit === null ? String(usage.calls) : `${usage.calls}/${current.toolCallsLimit}`, format: "text" },
          { id: "reports", label: "Reports this month", value: current.reportsLimit === null ? String(usage.reports) : `${usage.reports}/${current.reportsLimit}`, format: "text" },
          { id: "users", label: "Users allowed", value: current.userLimit, format: "integer" },
        ] : [],
        message: "Payment happens on Stripe's page, outside this chat. Ask to upgrade to Pro or Team for a checkout link.",
      });
    } catch {
      return failure("Could not read this company's plan. Retry the request.");
    }
  });

  server.registerTool("upgrade_plan", {
    title: "Upgrade the company plan",
    description: "Start a Stripe Checkout for the Pro or Team plan. Company admins only. Payment happens on Stripe's page outside the chat; the plan changes only after Stripe confirms the payment by webhook. Never asks for card details.",
    inputSchema: toolInputSchemas.upgrade_plan,
    outputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  }, async ({ plan: planCode }, context) => {
    if (!hasTenantRole(tenant, "admin")) return failure("Forbidden: only a company admin can change the plan.");
    try {
      const checkoutState = await inCompany(tenant, env, async (client) => {
        const plan = await getPlan(client, planCode);
        if (!plan?.stripePriceId) return { plan, checkout: undefined };
        const echoed = context.mcpReq.requestState<ConfirmationPayload>();
        if (echoed?.toolName === "upgrade_plan" && echoed.confirmationPhrase === "UPGRADE") {
          const existing = await latestOpenCheckoutSession(client, tenant.orgId, planCode);
          if (existing) return { plan, checkout: { id: existing.sessionId, url: existing.checkoutUrl } };
        }
        return { plan, checkout: undefined };
      });
      if (!checkoutState.plan) return failure(`Unknown plan: ${planCode}.`);
      if (!checkoutState.plan.stripePriceId) {
        return failure(`The ${planCode} plan has no Stripe price yet. Ask the operator to run the Stripe setup script.`);
      }
      let checkout = checkoutState.checkout;
      if (!checkout) {
        const created = await createCheckoutSession(env, {
          priceId: checkoutState.plan.stripePriceId,
          successUrl: `${env.BETTER_AUTH_URL}/mcp?checkout=success`,
          cancelUrl: `${env.BETTER_AUTH_URL}/mcp?checkout=cancelled`,
        });
        await inCompany(tenant, env, (client) => recordCheckoutSession(client, {
          sessionId: created.id, orgId: tenant.orgId, planCode, userId: tenant.userId, checkoutUrl: created.url,
        }));
        checkout = created;
      }
      const requestState = await confirmationCodec.mint({
        version: 1,
        toolName: "upgrade_plan",
        argumentsDigest: await digestConfirmationArguments({ plan: planCode }),
        confirmationPhrase: "UPGRADE",
      }, context);
      return upgradeResponse(server, context, checkout.url, checkoutState.plan, requestState);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      const reason = message.startsWith("Stripe ")
        ? message.slice(0, 240)
        : error instanceof Error ? error.name.slice(0, 64) : "unknown";
      console.error({ event: "upgrade_plan_failed", reason });
      return failure(`Could not start the upgrade: ${reason}. Retry the request.`);
    }
  });
}

export function createStockroomServer(tenant: TenantContext, env: Env, ctx: ExecutionContext): McpServer {
  const confirmationCodec = createConfirmationCodec(env.REQUEST_STATE_HMAC_SECRET, tenant);
  const server = new McpServer(
    { name: "learn-mcp-step-21", version: "1.0.0" },
    { capabilities: mcpAppServerCapabilities, requestState: { verify: confirmationCodec.verify } },
  );
  installToolAudit(server, tenant, () => getUserStateStub(env, tenant.orgId, tenant.userId).consumeRequest());
  registerWidgetResources(server);
  registerInventoryTools(server, tenant, env, confirmationCodec);
  createTenantSkillsExtension(tenant, env).attach(server);
  return server;
}

export default {
  async queue(batch: MessageBatch, env: Env): Promise<void> {
    await consumeImportQueue(batch as MessageBatch<ImportMessage>, env);
  },
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") {
      const preflight = handleMcpPreflight(request);
      if (preflight) return preflight;
    }
    // Stripe calls this with no signed-in user; the signature is the proof.
    if (request.method === "POST" && url.pathname === "/stripe/webhook") {
      return handleStripeWebhook(request, env);
    }
    const auth = createAuth(env);

    if (request.method === "GET" && url.pathname === "/sign-in") {
      return new Response(signInPage, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (request.method === "GET" && url.pathname === "/consent") {
      return withOAuthDiagnostics(request, async () =>
        new Response(consentPage, { headers: { "Content-Type": "text/html; charset=utf-8" } }),
      );
    }
    if (request.method === "GET" && url.pathname === "/select-company") {
      return withOAuthDiagnostics(request, async () =>
        new Response(selectCompanyPage, { headers: { "Content-Type": "text/html; charset=utf-8" } }),
      );
    }
    if (request.method === "GET" && url.pathname === "/plans") {
      return new Response(plansPage, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (url.pathname !== "/mcp") {
      return withOAuthDiagnostics(request, (authenticatedRequest) =>
        auth.handler(normalizeOAuthPath(withRequiredSalesScopes(authenticatedRequest))));
    }

    let grantedScopeNames: string[] = [];
    let authFailureReason: string | undefined;
    const protectedHandler = requireMcpAuth(
      auth,
      async (authenticatedRequest, claims) => {
        grantedScopeNames = typeof claims.scope === "string" ? claims.scope.split(/\s+/) : [];
        const resolution = await resolveTenantOrForbidden(claims, env.AUTH_DB);
        if (!resolution.tenant) {
          authFailureReason = resolution.reason;
          return resolution.response;
        }
        const tenant: TenantContext = resolution.tenant;
        if (authenticatedRequest.method === "POST") {
          const body = await authenticatedRequest.clone().json<JsonRpcRequest>();
          if (body?.method === "tools/call") {
            const toolName = (body.params as { name?: unknown } | undefined)?.name;
            if (typeof toolName !== "string") return Response.json({ error: "Bad request: tool name is required." }, { status: 400 });
            const denied = requireToolPermission({ scope: claims.scope }, tenant, toolName);
            if (denied) return denied;
            const gate = await usageGate(env, tenant, toolName, body.id);
            if (gate) return gate;
          }
        }
        const handler = createMcpHandler(() => createStockroomServer(tenant, env, ctx), {
          route: "/mcp",
          onerror: (error) => console.error({
            event: "mcp_handler_error",
            errorType: error instanceof Error ? error.name.slice(0, 64) : "unknown",
            stackFrames: error instanceof Error ? error.stack?.split("\n").slice(1, 5) : [],
          }),
        });
        // Better Auth attaches its private verification symbol to the platform
        // context. Authentication is already complete here; don't pass that
        // provider context into the MCP SDK's separate OAuth-context parser.
        const mcpContext = {
          waitUntil: (promise: Promise<unknown>) => ctx.waitUntil(promise),
          passThroughOnException: () => ctx.passThroughOnException(),
        } as ExecutionContext;
        return handler(authenticatedRequest, env, mcpContext);
      },
      {
        resource: `${env.BETTER_AUTH_URL}/mcp`,
        issuer: env.BETTER_AUTH_URL,
        requiredScopes: ["mcp"],
      },
    );
    let response: Response;
    try {
      response = await protectedHandler(withApiKeyBearerFallback(request));
    } catch {
      authFailureReason = "authentication_handler_failure";
      response = Response.json({ error: "The MCP request could not be authenticated." }, { status: 500 });
    }
    response = useRootProtectedResourceChallenge(response, env.BETTER_AUTH_URL);
    logMcpAuthentication(request, response, { grantedScopeNames, authFailureReason });
    return addMcpCorsHeaders(request, response);
  },
} satisfies ExportedHandler<Env>;
