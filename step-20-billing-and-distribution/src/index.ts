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
import { registerSalesReportTools } from "./sales-report-tools";
import { cancelSalesReportsForRemovedMember } from "./sales-report-workflow";
import { handleSalesTaskRequest } from "./sales-report-tasks";
import { mcpAppServerCapabilities, registerWidgetResources, widgetUris } from "./widgets/register";
import {
  createOrderForTenant,
  createOrderInput,
  CreateOrderValidationError,
} from "./db/create-order";
import { createCustomerForTenant, createCustomerInput } from "./db/create-customer";
import { createProductForTenant, createProductInput } from "./db/create-product";
import { readCompanyPlaybook, updateCompanyPlaybook } from "./db/company-playbook";
import { createTenantSkillsExtension } from "./skills";
import { embedTexts } from "./embeddings";
import { requireToolPermission } from "./security";
import { createConfirmationCodec, confirmationInputFields, digestConfirmationArguments, requireDestructiveConfirmation, withoutConfirmationFields, type ConfirmationPayload } from "./destructive-confirmation";
import { getUserStateStub } from "./user-state";
import { saveDraftOrder } from "./user-state-core";
import { findProductsForTenant, searchPolicyForTenant } from "./db/semantic-search";
import { addPolicyDocumentInput, replacePolicyDocumentForTenant, splitPolicyRules } from "./db/policy-documents";
import {
  buildListOrdersQuery,
  buildSalesSummaryQuery,
  encodeOrderCursor,
  listOrdersInput,
  salesSummaryInput,
} from "./db/sales-queries";
import { monthPointLabel, resolvePeriod } from "./db/periods";
import {
  averageOrderTotal,
  changeFraction,
  previousRange,
  topCustomerQuery,
  topProductQuery,
  totalsQuery,
} from "./db/sales-overview";
import { handleBusinessEventBatch, publishAllPendingOutbox, publishTenantOutbox } from "./event-outbox";
import { getSalesReport } from "./db/sales-reports";
import { markUntrustedBusinessData } from "./untrusted-data";
import { installToolAudit } from "./tool-audit";
import { addMcpCorsHeaders, handleMcpPreflight, useRootProtectedResourceChallenge } from "./mcp-http";
import { normalizeOAuthPath, withRequiredSalesScopes } from "./oauth-path";
import { createCheckoutSession, handleStripeWebhook, supportsUrlElicitation } from "./billing";
import { getCompanyPlan, getPlan, getSubscription, latestOpenCheckoutSession, listPlans, recordCheckoutSession, type PlanRow } from "./db/billing";
import { getCompanyUsageStub } from "./company-usage";

export { UserState } from "./user-state";
export { SalesReportWorkflow } from "./sales-report-workflow";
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
  } catch {
    return Response.json(toolErrorResult(requestId, "Could not check your plan and usage. Retry the request.", { error: "usage_check_failed" }));
  }
}

async function writeLimitError(tenant: TenantContext, env: Env): Promise<string | undefined> {
  const limit = await getUserStateStub(env, tenant.orgId, tenant.userId).consumeWrite();
  return limit.allowed ? undefined :
    `RATE_LIMITED: try again after ${limit.retryAfterSeconds} seconds / at ${new Date(limit.retryAt).toISOString()}; retrying sooner won't work.`;
}

function registerSalesTools(server: McpServer, tenant: TenantContext, env: Env, ctx: ExecutionContext, confirmationCodec: ReturnType<typeof createConfirmationCodec>): void {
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
    description: "Switch this Claude connection to a company you belong to. Supply its exact name or organization ID; future tools will use that company's database.",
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

  server.registerTool("get_company_playbook", {
    title: "Get company playbook",
    description: "Read this company's sales targets, terms, sign-off steps, and monthly sales threshold. Use to check the threshold before placing a test order.",
    inputSchema: toolInputSchemas.get_company_playbook,
    outputSchema,
    annotations: readOnly,
  }, async () => {
    try {
      return result({ orgId: tenant.orgId, playbook: await readCompanyPlaybook(env.AUTH_DB, tenant.orgId) });
    } catch {
      return failure("Could not read this company's playbook. Retry the request.");
    }
  });

  server.registerTool("update_company_playbook", {
    title: "Update company playbook",
    description: "Update this company's sales targets, product terms, sign-off steps, or monthly sales event threshold. Admin only; set monthly_sales_threshold in USD, or set it to 0 to disable sales.threshold_reached.",
    inputSchema: toolInputSchemas.update_company_playbook,
    outputSchema,
    annotations: writeAction,
  }, async (input, context) => {
    if (!hasTenantRole(tenant, "admin")) return failure("Forbidden: this tool requires the company admin role.");
    const actionInput = withoutConfirmationFields(input);
    const parsed = toolInputSchemas.update_company_playbook.safeParse(actionInput);
    if (!parsed.success) return failure("Provide at least one playbook field, with each field at most 1,000 characters.");
    const confirmation = await requireDestructiveConfirmation({
      server, context, codec: confirmationCodec, tenant, toolName: "update_company_playbook",
      arguments: parsed.data, phrase: "UPDATE", summary: "Replace the selected company playbook fields",
      confirmationToken: input.confirmation_token, confirmation: input.confirmation,
    });
    if (!confirmation.confirmed) return confirmation.response;
    const limited = await writeLimitError(tenant, env);
    if (limited) return failure(limited);
    try {
      const fields = {
        ...(parsed.data.sales_targets !== undefined ? { salesTargets: parsed.data.sales_targets } : {}),
        ...(parsed.data.product_terms !== undefined ? { productTerms: parsed.data.product_terms } : {}),
        ...(parsed.data.signoff_steps !== undefined ? { signoffSteps: parsed.data.signoff_steps } : {}),
        ...(parsed.data.monthly_sales_threshold !== undefined ? { monthlySalesThreshold: parsed.data.monthly_sales_threshold } : {}),
      };
      return result({ orgId: tenant.orgId, playbook: await updateCompanyPlaybook(env.AUTH_DB, tenant.orgId, fields) });
    } catch {
      return failure("Could not update this company's playbook. Retry the request.");
    }
  });

  const thresholdView = { kind: "kpi" as const, title: "Monthly sales target", period: { label: "Month to date" } };
  registerAppTool(server, "get_sales_threshold", {
    title: "Check monthly sales threshold",
    description: "Show the active company's monthly target and month-to-date sales as KPI cards. Reports the additional order total needed to reach the target, or says if this month's target has already been reached. Use for target progress; use get_sales_summary for trends and list_orders for individual orders.",
    inputSchema: toolInputSchemas.get_sales_threshold,
    outputSchema,
    annotations: readOnly,
    _meta: { ui: { resourceUri: widgetUris.kpiCard } },
  }, async () => {
    try {
      const playbook = await readCompanyPlaybook(env.AUTH_DB, tenant.orgId);
      const monthToDate = await inCompany(tenant, env, async (client) => {
        const query = await client.query<{ total: string | number }>(
          `SELECT COALESCE(SUM(oi.quantity * oi.unit_price), 0) AS total
           FROM orders o JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.id
           WHERE o.org_id = $1 AND o.status <> 'cancelled'
             AND o.placed_at >= date_trunc('month', now())
             AND o.placed_at < date_trunc('month', now()) + interval '1 month'`,
          [tenant.orgId],
        );
        return Number(query.rows[0]?.total ?? 0);
      });
      const threshold = playbook.monthlySalesThreshold;
      const alreadyReached = threshold > 0 && monthToDate >= threshold;
      const remaining = threshold === 0 || alreadyReached ? null : Number((threshold - monthToDate).toFixed(2));
      return result({
        view: thresholdView,
        kpis: [
          { id: "target", label: "Monthly target", value: threshold, format: "currency" },
          { id: "monthToDate", label: "Month to date", value: Number(monthToDate.toFixed(2)), format: "currency", tone: alreadyReached ? "good" : "neutral" },
          {
            id: "remaining",
            label: threshold === 0 ? "Threshold disabled" : alreadyReached ? "Over target" : "Still needed",
            value: threshold === 0 ? "Disabled" : remaining ?? monthToDate - threshold,
            format: threshold === 0 ? "text" : "currency",
            tone: threshold === 0 ? "neutral" : alreadyReached ? "good" : "warn",
          },
        ],
        threshold,
        monthToDate: Number(monthToDate.toFixed(2)),
        additionalOrderTotalNeeded: remaining,
        thresholdDisabled: threshold === 0,
        thresholdAlreadyReachedThisMonth: alreadyReached,
        currency: "USD",
      }, widgetUris.kpiCard);
    } catch {
      return failure("Could not read the company's monthly sales threshold and current sales. Retry the request.");
    }
  });

  registerAppTool(server, "get_sales_overview", {
    title: "Sales overview",
    description: "Show headline sales for a period as KPI cards: revenue, orders, units, average order value, the change against the previous equal-length period, and the top product and customer. Use this first for 'how are we doing'. For a trend or ranking chart use get_sales_summary; for target progress use get_sales_threshold. Defaults to this month.",
    inputSchema: toolInputSchemas.get_sales_overview,
    outputSchema,
    annotations: readOnly,
    _meta: { ui: { resourceUri: widgetUris.kpiCard } },
  }, async (input) => {
    const usd = (value: number) => `$${Math.round(value).toLocaleString("en-US")}`;
    try {
      const period = resolvePeriod(input) ?? resolvePeriod({ period: "this_month" })!;
      // An open-ended custom range cannot be compared fairly, so skip the
      // comparison instead of inventing a previous window.
      const comparePrevious = input.comparePrevious !== false && Boolean(period.from && period.to);
      const current = {
        from: period.from ?? "1970-01-01T00:00:00.000Z",
        to: period.to ?? new Date().toISOString(),
      };
      const previous = previousRange(current);
      const data = await inCompany(tenant, env, async (client) => {
        const totalsBuilt = totalsQuery(tenant.orgId, current, previous);
        const totalsResult = await client.query(totalsBuilt.text, totalsBuilt.values);
        const productBuilt = topProductQuery(tenant.orgId, current);
        const productResult = await client.query(productBuilt.text, productBuilt.values);
        const customerBuilt = topCustomerQuery(tenant.orgId, current);
        const customerResult = await client.query(customerBuilt.text, customerBuilt.values);
        return { totals: totalsResult.rows[0], topProduct: productResult.rows[0], topCustomer: customerResult.rows[0] };
      });

      const totals = (data.totals ?? {}) as Record<string, string | number>;
      const revenue = Number(totals.revenue ?? 0);
      const orderCount = Number(totals.orderCount ?? 0);
      const units = Number(totals.units ?? 0);
      const previousRevenue = Number(totals.previousRevenue ?? 0);
      const previousOrderCount = Number(totals.previousOrderCount ?? 0);
      const previousUnits = Number(totals.previousUnits ?? 0);
      const averageOrderValue = averageOrderTotal(revenue, orderCount);
      const previousAverageOrderValue = averageOrderTotal(previousRevenue, previousOrderCount);
      const change = comparePrevious ? {
        revenue: changeFraction(revenue, previousRevenue),
        orderCount: changeFraction(orderCount, previousOrderCount),
        units: changeFraction(units, previousUnits),
        averageOrderValue: changeFraction(averageOrderValue, previousAverageOrderValue),
      } : null;

      const topProduct = data.topProduct as Record<string, string | number> | undefined;
      const topCustomer = data.topCustomer as Record<string, string | number> | undefined;
      const highlights = [
        ...(topProduct ? [{ label: "Top product", value: `${topProduct.name} · ${usd(Number(topProduct.revenue))}` }] : []),
        ...(topCustomer ? [{ label: "Top customer", value: `${topCustomer.name} · ${usd(Number(topCustomer.revenue))}` }] : []),
      ];

      return result({
        view: { kind: "kpi", title: "Sales overview", period: { label: period.label, from: period.from, to: period.to } },
        period: { key: period.key, label: period.label, from: period.from, to: period.to },
        totals: { revenue, orderCount, units, averageOrderValue },
        previous: comparePrevious ? {
          label: "Previous period", revenue: previousRevenue, orderCount: previousOrderCount,
          units: previousUnits, averageOrderValue: previousAverageOrderValue,
        } : null,
        change,
        topProduct: topProduct
          ? { name: String(topProduct.name), revenue: Number(topProduct.revenue), units: Number(topProduct.units) }
          : null,
        topCustomer: topCustomer
          ? { name: String(topCustomer.name), revenue: Number(topCustomer.revenue), orderCount: Number(topCustomer.orderCount) }
          : null,
        kpis: [
          { id: "revenue", label: "Revenue", value: revenue, format: "currency", change: change?.revenue ?? null },
          { id: "orders", label: "Orders", value: orderCount, format: "integer", change: change?.orderCount ?? null },
          { id: "units", label: "Units sold", value: units, format: "integer", change: change?.units ?? null },
          { id: "averageOrder", label: "Average order", value: averageOrderValue, format: "currency", change: change?.averageOrderValue ?? null },
        ],
        highlights,
        currency: "USD",
        message: orderCount === 0 ? "No orders were placed in this period." : undefined,
      }, widgetUris.kpiCard);
    } catch {
      return failure("Could not read the sales overview. Retry the request.");
    }
  });

  registerAppTool(server, "get_my_plan", {
    title: "My plan",
    description: "Show this company's current plan, its monthly limits and allowed seats, and the available upgrade options. The server enforces the plan on every tool call; this tool only reports it. Payment is never taken here.",
    inputSchema: toolInputSchemas.get_my_plan,
    outputSchema,
    annotations: readOnly,
    _meta: { ui: { resourceUri: widgetUris.kpiCard } },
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
      }, widgetUris.kpiCard);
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
      // Echo only the Stripe error type (no key, customer or argument data).
      const reason = message.startsWith("Stripe ")
        ? message.slice(0, 240)
        : error instanceof Error ? error.name.slice(0, 64) : "unknown";
      console.error({ event: "upgrade_plan_failed", reason });
      return failure(`Could not start the upgrade: ${reason}. Retry the request.`);
    }
  });

  // Escape LIKE metacharacters so a search for "100%" or "a_b" matches text,
  // not a pattern, while remaining a bound parameter.
  const likePattern = (search: string) => `%${search.replace(/[\\%_]/g, "\\$&")}%`;

  const listCustomers = async ({ limit, offset, search }: z.infer<typeof toolInputSchemas.list_customers>) => {
    const pageSize = limit ?? 20;
    const pageOffset = offset ?? 0;
    try {
      const rows = await inCompany(tenant, env, async (client) => {
        const query = await client.query(
          `SELECT id, name, email, city, created_at AS "createdAt"
           FROM customers WHERE org_id = $1
             AND ($2::text IS NULL OR name ILIKE $2 ESCAPE '\\')
           ORDER BY name, id LIMIT $3 OFFSET $4`,
          [tenant.orgId, search ? likePattern(search) : null, pageSize + 1, pageOffset],
        );
        return query.rows;
      });
      const hasMore = rows.length > pageSize;
      const customers = hasMore ? rows.slice(0, pageSize) : rows;
      return result({
        view: { kind: "table", title: search ? `Customers matching "${search}"` : "Customers" },
        customers,
        columns: [
          { key: "name", label: "Customer" },
          { key: "email", label: "Email" },
          { key: "city", label: "City" },
          { key: "createdAt", label: "Added", format: "date" },
        ],
        rows: customers,
        limit: pageSize,
        offset: pageOffset,
        hasMore,
        nextOffset: hasMore ? pageOffset + pageSize : null,
      }, widgetUris.dataTable);
    } catch {
      return failure("Could not read customers. Retry the request.");
    }
  };
  const listCustomerOptions = {
    title: "List customers",
    description: "Show a table of the selected company's customers, with an optional name search so you can resolve a customer before listing their orders or starting an order. Use this for customer records; for order totals use get_sales_overview.",
    inputSchema: toolInputSchemas.list_customers,
    outputSchema,
    annotations: readOnly,
    _meta: { ui: { resourceUri: widgetUris.dataTable } },
  };
  registerAppTool(server, "list_customers", listCustomerOptions, listCustomers);
  registerAppTool(server, "listCustomers", listCustomerOptions, listCustomers);

  const listProducts = async ({ limit, offset, search }: z.infer<typeof toolInputSchemas.list_products>) => {
    const pageSize = limit ?? 20;
    const pageOffset = offset ?? 0;
    try {
      const rows = await inCompany(tenant, env, async (client) => {
        const query = await client.query(
          `SELECT id, sku, name, description, unit_price AS "unitPrice", created_at AS "createdAt"
           FROM products WHERE org_id = $1
             AND ($2::text IS NULL OR name ILIKE $2 ESCAPE '\\' OR sku ILIKE $2 ESCAPE '\\')
           ORDER BY name, id LIMIT $3 OFFSET $4`,
          [tenant.orgId, search ? likePattern(search) : null, pageSize + 1, pageOffset],
        );
        return query.rows.map((row) => ({ ...row, unitPrice: Number(row.unitPrice) }));
      });
      const hasMore = rows.length > pageSize;
      const products = hasMore ? rows.slice(0, pageSize) : rows;
      return result({
        view: { kind: "table", title: search ? `Products matching "${search}"` : "Products" },
        products,
        columns: [
          { key: "name", label: "Product" },
          { key: "sku", label: "SKU" },
          { key: "unitPrice", label: "Price", format: "currency", align: "end" },
          { key: "createdAt", label: "Added", format: "date" },
        ],
        rows: products,
        limit: pageSize,
        offset: pageOffset,
        hasMore,
        nextOffset: hasMore ? pageOffset + pageSize : null,
      }, widgetUris.dataTable);
    } catch {
      return failure("Could not read products. Retry the request.");
    }
  };
  const listProductOptions = {
    title: "List products",
    description: "Show a table of the selected company's products with SKU, catalog price and description, optionally filtered by a name or SKU search. Use this to browse the catalog; to match a description by meaning use find_products, and to place an order use open_order_form.",
    inputSchema: toolInputSchemas.list_products,
    outputSchema,
    annotations: readOnly,
    _meta: { ui: { resourceUri: widgetUris.dataTable } },
  };
  registerAppTool(server, "list_products", listProductOptions, listProducts);
  registerAppTool(server, "listProducts", listProductOptions, listProducts);

  server.registerTool("create_customer", {
    title: "Create a customer",
    description: "Add a customer to the company selected by this connection. Company identity is never supplied as tool input.",
    inputSchema: toolInputSchemas.create_customer,
    outputSchema,
    annotations: writeAction,
  }, async (input) => {
    const limited = await writeLimitError(tenant, env);
    if (limited) return failure(limited);
    const parsed = createCustomerInput.safeParse(input);
    if (!parsed.success) return failure("Invalid customer details; provide a valid name, email and city.");
    try {
      const customer = await inCompany(tenant, env, (client) =>
        createCustomerForTenant(client, tenant.orgId, parsed.data),
      );
      return result({ customer });
    } catch {
      return failure("Could not create the customer. Check for an existing email and retry.");
    }
  });

  server.registerTool("create_product", {
    title: "Create a product",
    description: "Add a product to the company selected by this connection. Company identity is never supplied as tool input.",
    inputSchema: toolInputSchemas.create_product,
    outputSchema,
    annotations: writeAction,
  }, async (input) => {
    const limited = await writeLimitError(tenant, env);
    if (limited) return failure(limited);
    const parsed = createProductInput.safeParse(input);
    if (!parsed.success) return failure("Invalid product details; provide a name, SKU, description and price with at most two decimals.");
    try {
      const [embedding] = await embedTexts(env, [parsed.data.description]);
      const product = await inCompany(tenant, env, (client) =>
        createProductForTenant(client, tenant.orgId, parsed.data, embedding),
      );
      return result({ product });
    } catch {
      return failure("Could not create and index the product. Check the SKU and retry.");
    }
  });

  registerAppTool(server, "find_products", {
    title: "Find products by meaning",
    description: "Show a table of products whose descriptions match what the user means, not just their words, with a match score. Use this when the user describes a product loosely; use list_products to browse the catalog by name or SKU.",
    inputSchema: toolInputSchemas.find_products,
    outputSchema,
    annotations: readOnly,
    _meta: { ui: { resourceUri: widgetUris.dataTable } },
  }, async ({ query, limit }) => {
    try {
      const [embedding] = await embedTexts(env, [query]);
      const matches = await inCompany(tenant, env, (client) =>
        findProductsForTenant(client, tenant.orgId, embedding, limit ?? 5),
      );
      const products = matches.filter((product) => product.similarity >= 0.45);
      return result({
        view: { kind: "table", title: "Products that match the description" },
        products,
        columns: [
          { key: "name", label: "Product" },
          { key: "sku", label: "SKU" },
          { key: "unitPrice", label: "Price", format: "currency", align: "end" },
          { key: "similarity", label: "Match", format: "percent", align: "end" },
        ],
        rows: products,
        abstained: products.length === 0,
        message: products.length === 0 ? "No product description is close enough to this request." : undefined,
      }, widgetUris.dataTable);
    } catch {
      return failure("Could not search product descriptions. Retry the request.");
    }
  });

  server.registerTool("search_sales_policy", {
    title: "Search sales policies",
    description: "Search the selected company's policy rules by meaning. Cite the returned document and line. If abstained is true, say the policies do not cover the question.",
    inputSchema: toolInputSchemas.search_sales_policy,
    outputSchema,
    annotations: readOnly,
  }, async ({ query }) => {
    try {
      const [embedding] = await embedTexts(env, [query]);
      const nearest = await inCompany(tenant, env, (client) =>
        searchPolicyForTenant(client, tenant.orgId, embedding, 3),
      );
      const passages = nearest
        .filter((passage) => passage.similarity >= 0.55)
        .map((passage) => ({ ...passage, similarity: Number(passage.similarity.toFixed(4)) }));
      return result({
        passages,
        abstained: passages.length === 0,
        message: passages.length === 0 ? "The company's policies do not cover this question." : undefined,
      });
    } catch {
      return failure("Could not search sales policies. Retry the request.");
    }
  });

  server.registerTool("add_policy_document", {
    title: "Add or replace a policy document",
    description: "For company admins: replace a sales policy with one numbered rule per non-empty line. Rules are embedded for tenant-scoped search.",
    inputSchema: toolInputSchemas.add_policy_document,
    outputSchema,
    annotations: { ...writeAction, destructiveHint: true },
  }, async (input, context) => {
    if (!hasTenantRole(tenant, "admin")) return failure("Forbidden: adding policy documents requires the company admin role.");
    const actionInput = withoutConfirmationFields(input);
    const parsed = addPolicyDocumentInput.safeParse(actionInput);
    if (!parsed.success) return failure("Invalid policy document; provide a name and up to 20,000 characters of rule text.");
    const confirmation = await requireDestructiveConfirmation({
      server, context, codec: confirmationCodec, tenant, toolName: "add_policy_document",
      arguments: parsed.data, phrase: "REPLACE", summary: `Replace policy document ${parsed.data.name}`,
      confirmationToken: input.confirmation_token, confirmation: input.confirmation,
    });
    if (!confirmation.confirmed) return confirmation.response;
    const limited = await writeLimitError(tenant, env);
    if (limited) return failure(limited);
    let passages;
    try {
      passages = splitPolicyRules(parsed.data.content);
    } catch (error) {
      return failure(error instanceof Error ? error.message : "Invalid policy rules.");
    }
    try {
      const embeddings = await embedTexts(env, passages.map((passage) => passage.content));
      const saved = await inCompany(tenant, env, (client) =>
        replacePolicyDocumentForTenant(client, tenant.orgId, parsed.data.name, passages, embeddings),
      );
      return result({ document: parsed.data.name, ...saved });
    } catch {
      return failure("Could not index this policy document. No document changes were saved; retry the request.");
    }
  });

  const listOrders = async (input: z.infer<typeof toolInputSchemas.list_orders>) => {
    const pageSize = input.limit ?? 20;
    try {
      const period = resolvePeriod(input);
      const queryInput = period ? { ...input, from: period.from, to: period.to } : input;
      const rows = await inCompany(tenant, env, async (client) => {
        const built = buildListOrdersQuery(tenant.orgId, queryInput);
        const query = await client.query(built.text, built.values);
        return query.rows;
      });
      const hasMore = rows.length > pageSize;
      const orders = hasMore ? rows.slice(0, pageSize) : rows;
      const last = orders.at(-1) as { id: string; placedAt: string } | undefined;
      return result({
        view: {
          kind: "table",
          title: "Orders",
          ...(period ? { period: { label: period.label, from: period.from, to: period.to } } : {}),
        },
        orders,
        columns: [
          { key: "customerName", label: "Customer" },
          { key: "placedAt", label: "Placed", format: "date" },
          { key: "status", label: "Status" },
          { key: "id", label: "Order ID" },
        ],
        rows: orders,
        limit: pageSize,
        nextCursor: hasMore && last ? encodeOrderCursor({ id: last.id, placedAt: last.placedAt }) : null,
      }, widgetUris.dataTable);
    } catch {
      return failure("Could not read orders. Retry the request.");
    }
  };
  const listOrderOptions = {
    title: "List orders",
    description: "Show a table of the selected company's individual orders, optionally filtered by a named period, one month, inclusive dates, customer or product. Continue with the returned cursor; do not use offsets. Use this for order records; for totals and trends use get_sales_overview or get_sales_summary.",
    inputSchema: toolInputSchemas.list_orders,
    outputSchema,
    annotations: readOnly,
    _meta: { ui: { resourceUri: widgetUris.dataTable } },
  };
  registerAppTool(server, "list_orders", listOrderOptions, listOrders);
  registerAppTool(server, "listOrders", listOrderOptions, listOrders);

  registerAppTool(server, "open_order_form", {
    title: "Open order form",
    description: "Open the interactive order form when a user wants to place an order. The form loads this company's customers and products, then calls create_order after the user submits. Use for creating an order; to read existing orders use list_orders. For direct structured requests, call create_order instead.",
    inputSchema: toolInputSchemas.getActiveCompany,
    outputSchema,
    annotations: readOnly,
    _meta: { ui: { resourceUri: widgetUris.orderForm } },
  }, async () => result({ view: { kind: "form", title: "New order" }, form: "order-entry" }, widgetUris.orderForm));

  registerAppTool(server, "get_sales_summary", {
    title: "Summarize sales",
    description: "Show revenue by month, product or customer as a bar chart, for a named period, one month or inclusive dates. Set topN to rank products or customers. Use this for trends and rankings; use get_sales_overview for the headline totals card, and list_orders for individual records.",
    inputSchema: toolInputSchemas.get_sales_summary,
    outputSchema,
    annotations: readOnly,
    _meta: { ui: { resourceUri: widgetUris.barChart } },
  }, async (input) => {
    try {
      const period = resolvePeriod(input);
      const queryInput = period ? { ...input, from: period.from, to: period.to } : input;
      const rows = await inCompany(tenant, env, async (client) => {
        const built = buildSalesSummaryQuery(tenant.orgId, queryInput);
        const query = await client.query(built.text, built.values);
        return query.rows.map((row) => ({ ...row, revenue: Number(row.revenue) }));
      });
      const points = rows.map((row) => ({
        label: input.groupBy === "month"
          ? monthPointLabel(String(row.period ?? ""))
          : String(row.entityName ?? "Unknown"),
        value: Number(row.revenue),
        secondary: Number(row.orderCount ?? 0),
        secondaryLabel: "orders",
      }));
      return result({
        view: {
          kind: "chart",
          title: `Revenue by ${input.groupBy}`,
          ...(period ? { period: { label: period.label, from: period.from, to: period.to } } : {}),
        },
        groupBy: input.groupBy,
        summaries: rows,
        points,
        unit: "USD",
      }, widgetUris.barChart);
    } catch {
      return failure("Could not summarize sales. Retry the request.");
    }
  });

  server.registerTool("create_order", {
    title: "Create an order",
    description: "Create a pending order for a customer in the selected company. Provide product IDs and positive quantities; prices are read from the current catalog. The order and all lines are saved together.",
    inputSchema: toolInputSchemas.create_order,
    outputSchema,
    annotations: writeAction,
  }, async (input, context) => {
    const parsed = createOrderInput.safeParse(withoutConfirmationFields(input));
    if (!parsed.success) {
      const details = parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`);
      return failure(`Invalid order: ${details.join("; ")}`);
    }
    const confirmation = await requireDestructiveConfirmation({
      server, context, codec: confirmationCodec, tenant, toolName: "create_order",
      arguments: parsed.data, phrase: "CREATE", summary: "Create a new pending sales order",
      confirmationToken: input.confirmation_token, confirmation: input.confirmation,
    });
    if (!confirmation.confirmed) return confirmation.response;
    const limited = await writeLimitError(tenant, env);
    if (limited) return failure(limited);
    try {
      const threshold = (await readCompanyPlaybook(env.AUTH_DB, tenant.orgId)).monthlySalesThreshold;
      const created = await inCompany(tenant, env, (client) =>
        createOrderForTenant(client, tenant.orgId, parsed.data, threshold, createTenantEnvelope(tenant)),
      );
      if (created.outboxEvents.length > 0) {
        ctx.waitUntil(publishTenantOutbox(env, tenant).catch(() => {
          console.error({ event: "business_event_outbox_publish_deferred", orgId: tenant.orgId });
        }));
      }
      const { outboxEvents: _outboxEvents, ...output } = created;
      return result(output);
    } catch (error) {
      if (error instanceof CreateOrderValidationError) return failure(error.message);
      return failure("Could not create the order. No changes were saved; check the details and retry.");
    }
  });

  registerAppTool(server, "list_recent_events", {
    title: "List recent business events",
    description: "Show a table of this company's recent order.created and sales.threshold_reached events with a short summary of each. Use this for 'what happened recently' questions; use show_event_report with an event ID to open a report started by a threshold event.",
    inputSchema: toolInputSchemas.list_recent_events,
    outputSchema,
    annotations: readOnly,
    _meta: { ui: { resourceUri: widgetUris.dataTable } },
  }, async ({ limit }) => {
    try {
      const events = await inCompany(tenant, env, async (client) => {
        const query = await client.query<{ id: string; name: string; payload: Record<string, string | number>; createdAt: Date | string }>(
          `SELECT id, name, payload, created_at AS "createdAt"
           FROM business_events WHERE org_id = $1
           ORDER BY created_at DESC, id DESC LIMIT $2`,
          [tenant.orgId, limit ?? 20],
        );
        return query.rows;
      });
      const summarize = (event: (typeof events)[number]) => {
        const payload = event.payload ?? {};
        if (event.name === "order.created") {
          return `Order for ${payload.name ?? "a customer"} · $${Number(payload.total ?? 0).toFixed(2)}`;
        }
        if (event.name === "sales.threshold_reached") {
          return `Target $${Number(payload.threshold ?? 0).toFixed(0)} reached with $${Number(payload.total ?? 0).toFixed(0)} in ${payload.month ?? "the month"}`;
        }
        return event.name;
      };
      const rows = events.map((event) => ({
        id: event.id,
        createdAt: event.createdAt,
        name: event.name,
        summary: summarize(event),
      }));
      return result({
        view: { kind: "table", title: "Recent activity" },
        events,
        columns: [
          { key: "createdAt", label: "When", format: "date" },
          { key: "name", label: "Event" },
          { key: "summary", label: "Summary" },
        ],
        rows,
        limit: limit ?? 20,
      }, widgetUris.dataTable);
    } catch {
      return failure("Could not read recent events. Apply the Step 20 Neon migrations, then retry.");
    }
  });

  server.registerTool("show_event_report", {
    title: "Show the report started by an event",
    description: "Open the sales report widget for the report started by a sales.threshold_reached event. Pass the event ID returned by list_recent_events.",
    inputSchema: toolInputSchemas.show_event_report,
    outputSchema,
    annotations: readOnly,
    _meta: { ui: { resourceUri: widgetUris.salesReport }, "ui/resourceUri": widgetUris.salesReport },
  }, async ({ event_id }) => {
    try {
      const task = await inCompany(tenant, env, async (client) => {
        const event = await client.query<{ taskId: string | null }>(
          `SELECT payload->>'reportTaskId' AS "taskId"
           FROM business_events WHERE org_id = $1 AND id = $2 AND name = 'sales.threshold_reached' LIMIT 1`,
          [tenant.orgId, event_id],
        );
        const taskId = event.rows[0]?.taskId;
        return taskId ? getSalesReport(client, tenant.orgId, taskId) : undefined;
      });
      if (!task) return failure("The event has no report task yet. Retry after the Queue consumer processes it.");
      const status = task.status === "published" ? "completed"
        : task.status === "failed" ? "failed"
          : task.status === "cancelled" || task.status === "refused" ? "cancelled"
            : task.status === "awaiting_confirmation" ? "input_required"
              : task.status;
      return result({
        view: { kind: "report", title: "Sales report" },
        taskId: task.runId, status, statusMessage: task.currentStep, currentStep: task.currentStep, error: task.error,
      }, widgetUris.salesReport);
    } catch {
      return failure("Could not load the event's sales report task. Retry the request.");
    }
  });

  const draftInput = toolInputSchemas.add_to_draft;
  server.registerTool("add_to_draft", {
    title: "Add a product to the draft order",
    description: "Add a catalog product and quantity to your private draft order. The company and user come from this verified connection.",
    inputSchema: draftInput,
    outputSchema,
    annotations: writeAction,
  }, async (input) => {
    const limited = await writeLimitError(tenant, env);
    if (limited) return failure(limited);
    const parsed = draftInput.safeParse(input);
    if (!parsed.success) return failure("Provide a valid product ID and quantity from 1 to 100,000.");
    const draft = await getUserStateStub(env, tenant.orgId, tenant.userId).addToDraft(parsed.data.productId, parsed.data.quantity);
    return result({ draft });
  });

  const draftColumns = [
    { key: "name", label: "Product" },
    { key: "sku", label: "SKU" },
    { key: "quantity", label: "Qty", format: "integer", align: "end" },
    { key: "unitPrice", label: "Unit price", format: "currency", align: "end" },
    { key: "lineTotal", label: "Line total", format: "currency", align: "end" },
  ];
  registerAppTool(server, "view_draft", {
    title: "View the draft order",
    description: "Show your private draft order as a table with current product names, SKUs, prices and line totals. Use this whenever the user asks what is in their draft; add items with add_to_draft and save the draft with submit_draft.",
    inputSchema: toolInputSchemas.view_draft,
    outputSchema,
    annotations: readOnly,
    _meta: { ui: { resourceUri: widgetUris.dataTable } },
  }, async () => {
    try {
      const draft = await getUserStateStub(env, tenant.orgId, tenant.userId).viewDraft();
      if (!draft || draft.items.length === 0) {
        return result({
          view: { kind: "table", title: "Draft order" },
          draft: null,
          lines: [],
          total: 0,
          columns: draftColumns,
          rows: [],
          message: "Your draft is empty. Add a product with add_to_draft first.",
        }, widgetUris.dataTable);
      }
      const productIds = draft.items.map((item) => item.productId);
      const products = await inCompany(tenant, env, async (client) => {
        const query = await client.query(
          `SELECT id, sku, name, unit_price AS "unitPrice"
           FROM products WHERE org_id = $1 AND id = ANY($2::uuid[])`,
          [tenant.orgId, productIds],
        );
        return query.rows.map((row) => ({ ...row, unitPrice: Number(row.unitPrice) }));
      });
      const byId = new Map(products.map((product) => [String(product.id), product]));
      const lines = draft.items.map((item) => {
        const product = byId.get(item.productId);
        const unitPrice = product ? Number(product.unitPrice) : 0;
        return {
          productId: item.productId,
          sku: product?.sku ?? null,
          name: product?.name ?? "(product no longer in the catalog)",
          quantity: item.quantity,
          unitPrice,
          lineTotal: Number((unitPrice * item.quantity).toFixed(2)),
          available: Boolean(product),
        };
      });
      const total = Number(lines.reduce((sum, line) => sum + line.lineTotal, 0).toFixed(2));
      const missing = lines.filter((line) => !line.available).map((line) => line.productId);
      return result({
        view: { kind: "table", title: "Draft order" },
        draft,
        lines,
        total,
        missingProducts: missing,
        columns: draftColumns,
        rows: lines,
        message: missing.length > 0 ? "Some draft products are no longer in the catalog. Remove them before submitting." : undefined,
      }, widgetUris.dataTable);
    } catch {
      return failure("Could not read your draft order. Retry the request.");
    }
  });

  server.registerTool("clear_draft", {
    title: "Clear the draft order",
    description: "Permanently remove your current draft order for this company.",
    inputSchema: toolInputSchemas.clear_draft,
    outputSchema,
    annotations: writeAction,
  }, async (input, context) => {
    const state = getUserStateStub(env, tenant.orgId, tenant.userId);
    const draft = await state.viewDraft();
    if (!draft) return result({ cleared: false, message: "There is no draft to clear." });
    const confirmation = await requireDestructiveConfirmation({
      server, context, codec: confirmationCodec, tenant, toolName: "clear_draft",
      arguments: { draftId: draft.draftId }, phrase: "CLEAR", summary: "Permanently delete your current draft order",
      confirmationToken: input.confirmation_token, confirmation: input.confirmation,
    });
    if (!confirmation.confirmed) return confirmation.response;
    const limited = await writeLimitError(tenant, env);
    if (limited) return failure(limited);
    const cleared = await state.clearDraftIfUnchanged(draft.draftId);
    return cleared ? result({ cleared: true }) : failure("The draft changed during confirmation. Review it and confirm again; no draft was removed.");
  });

  const submitDraftInput = toolInputSchemas.submit_draft;
  server.registerTool("submit_draft", {
    title: "Submit the draft order",
    description: "Validate your draft and save it as a pending Neon order for the supplied customer. Repeating a successful submission returns the same order.",
    inputSchema: submitDraftInput,
    outputSchema,
    annotations: { ...writeAction, idempotentHint: true },
  }, async (input, context) => {
    const parsed = submitDraftInput.safeParse(withoutConfirmationFields(input));
    if (!parsed.success) return failure("Provide a valid customer ID from this company.");
    const state = getUserStateStub(env, tenant.orgId, tenant.userId);
    const draft = await state.viewDraft();
    if (!draft) {
      const previous = await state.lastSubmission();
      return previous ? result({ order: JSON.parse(previous.orderJson) as Record<string, unknown>, idempotentRetry: true }) : failure("There is no draft to submit. Add products first.");
    }
    const orderInput = createOrderInput.safeParse({ customerId: parsed.data.customerId, items: draft.items });
    if (!orderInput.success) return failure("The draft is invalid. Review its products and quantities before retrying.");
    const confirmation = await requireDestructiveConfirmation({
      server, context, codec: confirmationCodec, tenant, toolName: "submit_draft",
      arguments: { customerId: parsed.data.customerId, draftId: draft.draftId, items: draft.items },
      phrase: "SUBMIT", summary: "Save this draft as a pending order and publish its order-created event",
      confirmationToken: input.confirmation_token, confirmation: input.confirmation,
    });
    if (!confirmation.confirmed) return confirmation.response;
    const limited = await writeLimitError(tenant, env);
    if (limited) return failure(limited);
    try {
      const threshold = (await readCompanyPlaybook(env.AUTH_DB, tenant.orgId)).monthlySalesThreshold;
      const created = await saveDraftOrder(
        draft,
        parsed.data.customerId,
        async (data) => {
          const saved = await inCompany(tenant, env, (client) =>
            createOrderForTenant(client, tenant.orgId, { ...data, draftId: draft.draftId }, threshold, createTenantEnvelope(tenant)),
          );
          const { outboxEvents: _outboxEvents, ...order } = saved;
          return order;
        },
        (draftId, order) => state.completeSubmission(draftId, JSON.stringify(order)),
      );
      ctx.waitUntil(publishTenantOutbox(env, tenant).catch(() => {
        console.error({ event: "business_event_outbox_publish_deferred", orgId: tenant.orgId });
      }));
      return result(created);
    } catch (error) {
      if (error instanceof CreateOrderValidationError) return failure(error.message);
      return failure("Could not save the draft as an order. The draft is unchanged; retry safely.");
    }
  });

  registerAppTool(server, "get_order", {
    title: "Get an order",
    description: "Show one order by UUID as a table of its line items, with the customer, status, placed date and total. Use this to inspect or explain a single order after list_orders found it.",
    inputSchema: toolInputSchemas.get_order,
    outputSchema,
    annotations: readOnly,
    _meta: { ui: { resourceUri: widgetUris.dataTable } },
  }, async ({ id }) => {
    try {
      const output = await inCompany(tenant, env, async (client) => {
        const orderResult = await client.query(
          `SELECT o.id, o.customer_id AS "customerId", c.name AS "customerName",
                  o.status, o.placed_at AS "placedAt"
           FROM orders o
           JOIN customers c ON c.org_id = o.org_id AND c.id = o.customer_id
           WHERE o.org_id = $1 AND o.id = $2 LIMIT 1`,
          [tenant.orgId, id],
        );
        const order = orderResult.rows[0];
        if (!order) return undefined;

        const itemResult = await client.query(
          `SELECT i.line_number AS "lineNumber", p.id AS "productId", p.sku,
                  p.name AS "productName", i.quantity, i.unit_price AS "unitPrice"
           FROM order_items i
           JOIN products p ON p.org_id = i.org_id AND p.id = i.product_id
           WHERE i.org_id = $1 AND i.order_id = $2
           ORDER BY i.line_number`,
          [tenant.orgId, id],
        );
        const items = itemResult.rows.map((item) => ({ ...item, unitPrice: Number(item.unitPrice) }));
        const total = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
        return { order: { ...order, items, total: Number(total.toFixed(2)) } };
      });
      if (!output) return failure("Order was not found.");
      const order = output.order;
      type OrderItem = { lineNumber: number; productName: string; sku: string; quantity: number; unitPrice: number };
      const items = order.items as OrderItem[];
      return result({
        view: {
          kind: "table",
          title: `Order ${String(order.id).slice(0, 8)}`,
          subtitle: `${String(order.customerName)} · ${String(order.status)}`,
        },
        order,
        columns: [
          { key: "lineNumber", label: "Line", format: "integer", align: "end" },
          { key: "productName", label: "Product" },
          { key: "sku", label: "SKU" },
          { key: "quantity", label: "Qty", format: "integer", align: "end" },
          { key: "unitPrice", label: "Unit price", format: "currency", align: "end" },
          { key: "lineTotal", label: "Line total", format: "currency", align: "end" },
        ],
        rows: items.map((item) => ({
          ...item,
          lineTotal: Number((item.unitPrice * item.quantity).toFixed(2)),
        })),
        total: order.total,
      }, widgetUris.dataTable);
    } catch {
      return failure("Could not read this order. Retry the request.");
    }
  });

  server.registerTool("get_schema", {
    title: "Describe sales schema",
    description: "Inspect columns, nullability, keys, indexes and foreign keys for the fixed Step 20 business tables. Never accepts SQL.",
    inputSchema: toolInputSchemas.get_schema,
    outputSchema,
    annotations: readOnly,
  }, async ({ table }) => {
    try {
      const columns = await inCompany(tenant, env, async (client) => {
        const filter = table ? "AND c.table_name = $1" : "";
        const parameters = table ? [table] : [];
        const query = await client.query(
          `SELECT c.table_name, c.column_name, c.data_type, c.is_nullable,
                  string_agg(DISTINCT tc.constraint_type, ', ' ORDER BY tc.constraint_type) AS constraint_types,
                  min(ccu.table_name) FILTER (WHERE tc.constraint_type = 'FOREIGN KEY') AS references_table
           FROM information_schema.columns c
           LEFT JOIN information_schema.key_column_usage kcu
             ON kcu.table_schema = c.table_schema AND kcu.table_name = c.table_name
            AND kcu.column_name = c.column_name
           LEFT JOIN information_schema.table_constraints tc
             ON tc.constraint_schema = kcu.constraint_schema AND tc.constraint_name = kcu.constraint_name
            AND tc.table_name = kcu.table_name AND tc.constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY', 'UNIQUE')
           LEFT JOIN information_schema.constraint_column_usage ccu
             ON ccu.constraint_schema = tc.constraint_schema AND ccu.constraint_name = tc.constraint_name
            AND tc.constraint_type = 'FOREIGN KEY'
           WHERE c.table_schema = 'public'
             AND c.table_name IN ('customers', 'products', 'orders', 'order_items')
             ${filter}
           GROUP BY c.table_name, c.column_name, c.data_type, c.is_nullable, c.ordinal_position
           ORDER BY c.table_name, c.ordinal_position`,
          parameters,
        );
        return query.rows;
      });
      return result({ tables: columns });
    } catch {
      return failure("Could not inspect the sales schema. Retry the request.");
    }
  });

  server.registerTool("list_company_members", {
    title: "List company members",
    description: "List people in the selected company. Available to current company admins only.",
    inputSchema: toolInputSchemas.list_company_members,
    outputSchema,
    annotations: readOnly,
  }, async () => {
    if (!hasTenantRole(tenant, "admin")) return failure("Forbidden: this tool requires the company admin role.");
    try {
      const resultSet = await env.AUTH_DB
        .prepare(
          `SELECT member.user_id AS userId, user.name, user.email, member.role, member.created_at AS createdAt
           FROM member JOIN user ON user.id = member.user_id
           WHERE member.organization_id = ?1 ORDER BY user.name LIMIT 100`,
        )
        .bind(tenant.orgId)
        .all<{ userId: string; name: string; email: string; role: string; createdAt: number }>();
      return result({ members: resultSet.results });
    } catch {
      return failure("Could not read company members. Retry the request.");
    }
  });
}

export function createSalesMcpServer(tenant: TenantContext, env: Env, ctx: ExecutionContext): McpServer {
  const confirmationCodec = createConfirmationCodec(env.REQUEST_STATE_HMAC_SECRET, tenant);
  const server = new McpServer(
    { name: "learn-mcp-step-20", version: "1.0.0" },
    { capabilities: mcpAppServerCapabilities, requestState: { verify: confirmationCodec.verify } },
  );
  installToolAudit(server, tenant, () => getUserStateStub(env, tenant.orgId, tenant.userId).consumeRequest());
  registerWidgetResources(server);
  registerSalesTools(server, tenant, env, ctx, confirmationCodec);
  registerSalesReportTools(server, tenant, env, () => writeLimitError(tenant, env), confirmationCodec,
    async () => {
      const plan = await inCompany(tenant, env, (client) => getCompanyPlan(client, tenant.orgId));
      const usage = await getCompanyUsageStub(env, tenant.orgId).peek();
      return { used: usage.reports, limit: plan?.reportsLimit ?? null };
    },
    async () => {
      const plan = await inCompany(tenant, env, (client) => getCompanyPlan(client, tenant.orgId));
      return getCompanyUsageStub(env, tenant.orgId).consumeReport({ reportsLimit: plan?.reportsLimit ?? null });
    });
  createTenantSkillsExtension(tenant, env).attach(server);
  return server;
}

export default {
  async queue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
    await handleBusinessEventBatch(batch, env);
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(publishAllPendingOutbox(env));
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
    const auth = createAuth(env, {
      onOrganizationMemberRemoved: (orgId, userId) => cancelSalesReportsForRemovedMember(env, orgId, userId),
    });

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
          if (body && typeof body === "object" && ["tasks/get", "tasks/update", "tasks/cancel"].includes(body.method ?? "")) {
            const taskResponse = await handleSalesTaskRequest(body, env, tenant);
            if (taskResponse) return taskResponse;
          }
        }
        const handler = createMcpHandler(() => createSalesMcpServer(tenant, env, ctx), {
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
