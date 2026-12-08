import { requireMcpAuth } from "@better-auth/mcp";
import { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { createAuth } from "./auth";
import { logMcpAuthentication, withOAuthDiagnostics } from "./auth-logging";
import { consentPage, selectCompanyPage, signInPage } from "./auth-pages";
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
import { createConfirmationCodec, confirmationInputFields, requireDestructiveConfirmation, withoutConfirmationFields } from "./destructive-confirmation";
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
import { handleBusinessEventBatch, publishAllPendingOutbox, publishTenantOutbox } from "./event-outbox";
import { getSalesReport } from "./db/sales-reports";
import { markUntrustedBusinessData } from "./untrusted-data";
import { installToolAudit } from "./tool-audit";
import { addMcpCorsHeaders, handleMcpPreflight, useRootProtectedResourceChallenge } from "./mcp-http";
import { normalizeOAuthPath, withRequiredSalesScopes } from "./oauth-path";

export { UserState } from "./user-state";
export { SalesReportWorkflow } from "./sales-report-workflow";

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

async function inCompany<T>(tenant: TenantContext, env: Env, run: (client: QueryClient) => Promise<T>): Promise<T> {
  return withTenantDatabase(env, tenant, run);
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

  server.registerTool("get_sales_threshold", {
    title: "Check monthly sales threshold",
    description: "Read the active company's monthly event threshold and month-to-date sales. Reports the additional order total needed to reach the threshold, or says if this month's threshold has already been reached.",
    inputSchema: toolInputSchemas.get_sales_threshold,
    outputSchema,
    annotations: readOnly,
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
      return result({
        threshold,
        monthToDate: Number(monthToDate.toFixed(2)),
        additionalOrderTotalNeeded: threshold === 0 || alreadyReached ? null : Number((threshold - monthToDate).toFixed(2)),
        thresholdDisabled: threshold === 0,
        thresholdAlreadyReachedThisMonth: alreadyReached,
        currency: "USD",
      });
    } catch {
      return failure("Could not read the company's monthly sales threshold and current sales. Retry the request.");
    }
  });

  const listCustomers = async ({ limit, offset }: z.infer<typeof toolInputSchemas.list_customers>) => {
    const pageSize = limit ?? 20;
    const pageOffset = offset ?? 0;
    try {
      const rows = await inCompany(tenant, env, async (client) => {
        const query = await client.query(
          `SELECT id, name, email, city, created_at AS "createdAt"
           FROM customers WHERE org_id = $1
           ORDER BY name, id LIMIT $2 OFFSET $3`,
          [tenant.orgId, pageSize, pageOffset],
        );
        return query.rows;
      });
      return result({ customers: rows, limit: pageSize, offset: pageOffset });
    } catch {
      return failure("Could not read customers. Retry the request.");
    }
  };
  const listCustomerOptions = {
    title: "List customers",
    description: "List customers in the selected company. Use limit and offset to page through results.",
    inputSchema: toolInputSchemas.list_customers,
    outputSchema,
    annotations: readOnly,
  };
  server.registerTool("list_customers", listCustomerOptions, listCustomers);
  server.registerTool("listCustomers", listCustomerOptions, listCustomers);

  const listProducts = async ({ limit, offset }: z.infer<typeof toolInputSchemas.list_products>) => {
    const pageSize = limit ?? 20;
    const pageOffset = offset ?? 0;
    try {
      const rows = await inCompany(tenant, env, async (client) => {
        const query = await client.query(
          `SELECT id, sku, name, description, unit_price AS "unitPrice", created_at AS "createdAt"
           FROM products WHERE org_id = $1
           ORDER BY name, id LIMIT $2 OFFSET $3`,
          [tenant.orgId, pageSize, pageOffset],
        );
        return query.rows.map((row) => ({ ...row, unitPrice: Number(row.unitPrice) }));
      });
      return result({ products: rows, limit: pageSize, offset: pageOffset });
    } catch {
      return failure("Could not read products. Retry the request.");
    }
  };
  const listProductOptions = {
    title: "List products",
    description: "List products in the selected company, including descriptions, SKU and current catalog price. Use limit and offset to page.",
    inputSchema: toolInputSchemas.list_products,
    outputSchema,
    annotations: readOnly,
  };
  server.registerTool("list_products", listProductOptions, listProducts);
  server.registerTool("listProducts", listProductOptions, listProducts);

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

  server.registerTool("find_products", {
    title: "Find products by meaning",
    description: "Find products by what their descriptions mean, not just matching words. Uses the selected company's catalog and returns a similarity score for each result.",
    inputSchema: toolInputSchemas.find_products,
    outputSchema,
    annotations: readOnly,
  }, async ({ query, limit }) => {
    try {
      const [embedding] = await embedTexts(env, [query]);
      const matches = await inCompany(tenant, env, (client) =>
        findProductsForTenant(client, tenant.orgId, embedding, limit ?? 5),
      );
      const products = matches.filter((product) => product.similarity >= 0.45);
      return result({
        products,
        abstained: products.length === 0,
        message: products.length === 0 ? "No product description is close enough to this request." : undefined,
      });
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
      const rows = await inCompany(tenant, env, async (client) => {
        const built = buildListOrdersQuery(tenant.orgId, input);
        const query = await client.query(built.text, built.values);
        return query.rows;
      });
      const hasMore = rows.length > pageSize;
      const orders = hasMore ? rows.slice(0, pageSize) : rows;
      const last = orders.at(-1) as { id: string; placedAt: string } | undefined;
      return result({
        orders,
        limit: pageSize,
        nextCursor: hasMore && last ? encodeOrderCursor({ id: last.id, placedAt: last.placedAt }) : null,
      }, widgetUris.orders);
    } catch {
      return failure("Could not read orders. Retry the request.");
    }
  };
  const listOrderOptions = {
    title: "List orders",
    description: "Show a table of the selected company's orders, optionally filtered by inclusive dates, customer or product. Continue with the returned cursor; do not use offsets.",
    inputSchema: toolInputSchemas.list_orders,
    outputSchema,
    annotations: readOnly,
    _meta: { ui: { resourceUri: widgetUris.orders } },
  };
  registerAppTool(server, "list_orders", listOrderOptions, listOrders);
  registerAppTool(server, "listOrders", listOrderOptions, listOrders);

  registerAppTool(server, "open_order_form", {
    title: "Open order form",
    description: "Open the interactive order form when a user wants to place an order. The form loads this company's customers and products, then calls create_order after the user submits. For direct structured requests, call create_order instead.",
    inputSchema: toolInputSchemas.getActiveCompany,
    outputSchema,
    annotations: readOnly,
    _meta: { ui: { resourceUri: widgetUris.orderForm } },
  }, async () => result({ form: "order-entry" }, widgetUris.orderForm));

  registerAppTool(server, "get_sales_summary", {
    title: "Summarize sales",
    description: "Summarize the selected company's revenue by month, product or customer and show it as a compact chart. Optionally bound by inclusive timestamps; also returns distinct order counts.",
    inputSchema: toolInputSchemas.get_sales_summary,
    outputSchema,
    annotations: readOnly,
    _meta: { ui: { resourceUri: widgetUris.salesChart } },
  }, async (input) => {
    try {
      const rows = await inCompany(tenant, env, async (client) => {
        const built = buildSalesSummaryQuery(tenant.orgId, input);
        const query = await client.query(built.text, built.values);
        return query.rows.map((row) => ({ ...row, revenue: Number(row.revenue) }));
      });
      return result({ groupBy: input.groupBy, summaries: rows }, widgetUris.salesChart);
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

  server.registerTool("list_recent_events", {
    title: "List recent business events",
    description: "List this company's recent order.created and sales.threshold_reached events. Payloads are compact and contain no email, address, or other full personal data.",
    inputSchema: toolInputSchemas.list_recent_events,
    outputSchema,
    annotations: readOnly,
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
      return result({ events, limit: limit ?? 20 });
    } catch {
      return failure("Could not read recent events. Apply the Step 18 Neon migrations, then retry.");
    }
  });

  server.registerTool("show_event_report", {
    title: "Show the report started by an event",
    description: "Open the task-status widget for the sales report started by a sales.threshold_reached event. Pass the event ID returned by list_recent_events.",
    inputSchema: toolInputSchemas.show_event_report,
    outputSchema,
    annotations: readOnly,
    _meta: { ui: { resourceUri: widgetUris.taskStatus }, "ui/resourceUri": widgetUris.taskStatus },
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
      return result({ taskId: task.runId, status, statusMessage: task.currentStep, currentStep: task.currentStep, error: task.error }, widgetUris.taskStatus);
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

  server.registerTool("view_draft", {
    title: "View the draft order",
    description: "Show your current draft order for this company.",
    inputSchema: toolInputSchemas.view_draft,
    outputSchema,
    annotations: readOnly,
  }, async () => result({ draft: await getUserStateStub(env, tenant.orgId, tenant.userId).viewDraft() }));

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

  server.registerTool("get_order", {
    title: "Get an order",
    description: "Read one order by UUID, including its customer, line items, sale-time prices and total, from the selected company.",
    inputSchema: toolInputSchemas.get_order,
    outputSchema,
    annotations: readOnly,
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
      return output ? result(output) : failure("Order was not found.");
    } catch {
      return failure("Could not read this order. Retry the request.");
    }
  });

  server.registerTool("get_schema", {
    title: "Describe sales schema",
    description: "Inspect columns, nullability, keys, indexes and foreign keys for the fixed Step 18 business tables. Never accepts SQL.",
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
    { name: "learn-mcp-step-18", version: "1.0.0" },
    { capabilities: mcpAppServerCapabilities, requestState: { verify: confirmationCodec.verify } },
  );
  installToolAudit(server, tenant, () => getUserStateStub(env, tenant.orgId, tenant.userId).consumeRequest());
  registerWidgetResources(server);
  registerSalesTools(server, tenant, env, ctx, confirmationCodec);
  registerSalesReportTools(server, tenant, env, () => writeLimitError(tenant, env), confirmationCodec);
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
