import type { TenantContext } from "./tenant.ts";

export type UserRequestLimiter = () => Promise<{ allowed: boolean; retryAfterSeconds: number }>;
export type AuditLogger = (record: { event: "mcp_tool_audit"; user: string; tool: string; time: string; result: string }) => void;

async function pseudonymousUser(tenant: Pick<TenantContext, "orgId" | "userId">): Promise<string> {
  const bytes = new TextEncoder().encode(`${tenant.orgId}\u0000${tenant.userId}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 24);
}

export function auditedToolHandler<TArgs extends unknown[], TResult>(
  tool: string,
  tenant: Pick<TenantContext, "orgId" | "userId">,
  limiter: UserRequestLimiter,
  handler: (...args: TArgs) => Promise<TResult> | TResult,
  log: AuditLogger = (record) => console.info(record),
): (...args: TArgs) => Promise<TResult | { isError: true; content: [{ type: "text"; text: string }] }> {
  return async (...args: TArgs) => {
    const time = new Date().toISOString();
    const user = await pseudonymousUser(tenant);
    let outcome = "error";
    try {
      const limit = await limiter();
      if (!limit.allowed) {
        outcome = "rate_limited";
        return { isError: true, content: [{ type: "text", text: `Rate limited. Retry after ${limit.retryAfterSeconds} seconds.` }] };
      }
      const result = await handler(...args);
      const record = result as { isError?: unknown; structuredContent?: { type?: unknown } } | null;
      outcome = record?.isError === true ? "denied_or_error" : "success";
      return result;
    } catch {
      outcome = "error";
      return { isError: true, content: [{ type: "text", text: "The tool could not complete. Retry the request." }] };
    } finally {
      log({ event: "mcp_tool_audit", user, tool: tool.slice(0, 80), time, result: outcome });
    }
  };
}

/** Wraps each registered tool callback so all reads and writes share the per-user bucket. */
export function installToolAudit(
  server: object,
  tenant: Pick<TenantContext, "orgId" | "userId">,
  limiter: UserRequestLimiter,
  log?: AuditLogger,
): void {
  type Register = (...args: unknown[]) => unknown;
  const target = server as { registerTool: Register };
  const original = target.registerTool.bind(server);
  target.registerTool = (...args: unknown[]) => {
    const index = args.length - 1;
    const handler = args[index];
    if (typeof handler === "function") {
      const name = typeof args[0] === "string" ? args[0] : "unknown_tool";
      args[index] = auditedToolHandler(name, tenant, limiter, handler as (...handlerArgs: unknown[]) => unknown, log);
    }
    return original(...args);
  };
}
