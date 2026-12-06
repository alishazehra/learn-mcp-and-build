import { tenantKey, type TenantContext } from "./tenant.ts";

export type TenantLimits = Readonly<{
  requestsPerMinute: number;
  maxObjectBytes: number;
}>;

const limits = {
  shared: Object.freeze({ requestsPerMinute: 60, maxObjectBytes: 10 * 1024 * 1024 }),
  dedicated: Object.freeze({ requestsPerMinute: 600, maxObjectBytes: 100 * 1024 * 1024 }),
} satisfies Record<TenantContext["tier"], TenantLimits>;

export class TenantLimitError extends Error {
  readonly resource: "rate" | "storage";

  constructor(resource: "rate" | "storage") {
    super(`The selected company's ${resource} limit has been reached.`);
    this.name = "TenantLimitError";
    this.resource = resource;
  }
}

export function tenantLimits(tenant: TenantContext): TenantLimits {
  return limits[tenant.tier];
}

/** observedRequests must come from the server-side rate counter, never tool input. */
export function assertTenantRequestLimit(tenant: TenantContext, observedRequests: number): void {
  if (!Number.isSafeInteger(observedRequests) || observedRequests < 0) {
    throw new TypeError("Observed request count must be a non-negative safe integer.");
  }
  if (observedRequests >= tenantLimits(tenant).requestsPerMinute) throw new TenantLimitError("rate");
}

export function assertTenantObjectSize(tenant: TenantContext, objectBytes: number): void {
  if (!Number.isSafeInteger(objectBytes) || objectBytes < 0) {
    throw new TypeError("Object size must be a non-negative safe integer.");
  }
  if (objectBytes > tenantLimits(tenant).maxObjectBytes) throw new TenantLimitError("storage");
}

export interface TenantRateLimitStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options: { expirationTtl: number }): Promise<void>;
}

/** KV-backed fixed-window counter. Its key and threshold come only from tenant context. */
export async function consumeTenantRequest(
  store: TenantRateLimitStore,
  tenant: TenantContext,
  now = Date.now(),
): Promise<boolean> {
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("Rate-limit time must be a non-negative safe integer.");
  const window = Math.floor(now / 60_000);
  const key = tenantKey(tenant, "rate", window);
  const storedCount = await store.get(key);
  const count = storedCount === null ? 0 : Number(storedCount);
  if (!Number.isSafeInteger(count) || count < 0) throw new Error("Tenant rate-limit counter is invalid.");
  if (count >= tenantLimits(tenant).requestsPerMinute) return false;
  await store.put(key, String(count + 1), { expirationTtl: 120 });
  return true;
}
