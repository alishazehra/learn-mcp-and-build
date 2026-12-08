import type { TenantContext } from "./tenant";
import { assertTenantObjectSize } from "./tenant-limits.ts";

export type TenantObjectBody = string | ArrayBuffer | ArrayBufferView;

export type TenantStorageEnv = Readonly<{ TENANT_FILES?: R2Bucket }>;

function encodePathPart(part: string | number): string {
  const value = String(part);
  if (value.length === 0) throw new Error("Tenant object key parts must not be empty.");
  if (value === "." || value === "..") throw new Error("Tenant object key parts must not traverse paths.");
  return encodeURIComponent(value);
}

/** Build object keys only from the request's verified tenant context. */
export function tenantR2Key(tenant: TenantContext, ...parts: readonly (string | number)[]): string {
  if (parts.length === 0) throw new Error("Tenant object keys need a resource path.");
  return `${encodePathPart(tenant.orgId)}/${parts.map(encodePathPart).join("/")}`;
}

function bodySize(body: TenantObjectBody): number {
  if (typeof body === "string") return new TextEncoder().encode(body).byteLength;
  if (body instanceof ArrayBuffer) return body.byteLength;
  return body.byteLength;
}

export function getTenantObject<TObject>(
  env: TenantStorageEnv,
  tenant: TenantContext,
  ...parts: readonly (string | number)[]
): Promise<TObject | null> {
  if (!env.TENANT_FILES) {
    console.warn("R2 not configured - storage disabled");
    return Promise.resolve(null);
  }
  return env.TENANT_FILES.get(tenantR2Key(tenant, ...parts)) as Promise<TObject | null>;
}

export function putTenantObject(
  env: TenantStorageEnv,
  tenant: TenantContext,
  body: TenantObjectBody,
  ...parts: readonly (string | number)[]
): Promise<R2Object | null | "disabled"> {
  if (!env.TENANT_FILES) {
    console.warn("R2 not configured - storage disabled");
    return Promise.resolve("disabled");
  }
  assertTenantObjectSize(tenant, bodySize(body));
  return env.TENANT_FILES.put(tenantR2Key(tenant, ...parts), body);
}
