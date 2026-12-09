import type { TenantContext } from "./tenant.ts";
import { companyScopedKey } from "./tenant.ts";

/** Supplier catalog and settings are read constantly and change rarely. */
export const CACHE_TTL_SECONDS = 300;

type CacheEnv = { CACHE: KVNamespace };
type TenantRef = Pick<TenantContext, "orgId">;

export function supplierCachePrefix(tenant: TenantRef): string {
  return companyScopedKey(tenant.orgId, "suppliers");
}

export function suppliersCacheKey(tenant: TenantRef, page: { limit: number; offset: number }): string {
  return companyScopedKey(tenant.orgId, "suppliers", String(page.limit), String(page.offset));
}

export function settingsCacheKey(tenant: TenantRef): string {
  return companyScopedKey(tenant.orgId, "settings");
}

/**
 * Reads KV first and falls back to the loader on a miss or any KV failure, so
 * a KV outage slows an answer but never breaks it. The value is cached for the
 * TTL, best effort.
 */
export async function readThroughCache<T>(
  env: CacheEnv,
  key: string,
  load: () => Promise<T>,
  ttl = CACHE_TTL_SECONDS,
): Promise<{ value: T; source: "kv" | "neon" }> {
  try {
    const cached = await env.CACHE.get(key, "json");
    if (cached !== null && cached !== undefined) return { value: cached as T, source: "kv" };
  } catch {
    // KV is down: fall through to the database.
  }
  const value = await load();
  try {
    await env.CACHE.put(key, JSON.stringify(value), { expirationTtl: ttl });
  } catch {
    // A failed write only means the next read goes to the database again.
  }
  return { value, source: "neon" };
}

/** Drops every cached supplier page for this company (and no other company). */
export async function invalidateSupplierCache(env: CacheEnv, tenant: TenantRef): Promise<void> {
  try {
    const listed = await env.CACHE.list({ prefix: supplierCachePrefix(tenant) });
    await Promise.all(listed.keys.map((entry) => env.CACHE.delete(entry.name)));
  } catch {
    // The 5-minute TTL bounds staleness if invalidation cannot run.
  }
}
