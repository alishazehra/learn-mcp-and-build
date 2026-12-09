import type { TenantContext } from "./tenant.ts";

export type UserRequestLimiter = () => Promise<{ allowed: boolean; retryAfterSeconds: number }>;
export type AuditRecord = {
  event: "mcp_tool_call";
  tool: string;
  userId: string;
  durationMs: number;
  result: "success" | "denied_or_error" | "rate_limited" | "error";
  errorType: "tool_error" | "rate_limited" | "exception" | null;
};
export type AuditLogger = (record: AuditRecord) => void;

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
  log: AuditLogger = (record) => console.info(JSON.stringify(record)),
): (...args: TArgs) => Promise<TResult | { isError: true; content: [{ type: "text"; text: string }] }> {
  return async (...args: TArgs) => {
    const startedAt = performance.now();
    const userId = await pseudonymousUser(tenant);
    let result: AuditRecord["result"] = "error";
    let errorType: AuditRecord["errorType"] = "exception";
    try {
      const limit = await limiter();
      if (!limit.allowed) {
        result = "rate_limited";
        errorType = "rate_limited";
        return { isError: true, content: [{ type: "text", text: `Rate limited. Retry after ${limit.retryAfterSeconds} seconds.` }] };
      }
      const value = await handler(...args);
      const record = value as { isError?: unknown } | null;
      if (record?.isError === true) {
        result = "denied_or_error";
        errorType = "tool_error";
      } else {
        result = "success";
        errorType = null;
      }
      return value;
    } catch {
      result = "error";
      errorType = "exception";
      return { isError: true, content: [{ type: "text", text: "The tool could not complete. Retry the request." }] };
    } finally {
      log({
        event: "mcp_tool_call",
        tool: tool.slice(0, 80),
        userId,
        durationMs: Math.round(performance.now() - startedAt),
        result,
        errorType,
      });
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
