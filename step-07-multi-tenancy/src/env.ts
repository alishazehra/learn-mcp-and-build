import type { AuthEnv } from "./auth";
import type { TenantRateLimiter } from "./tenant-rate-limiter";

export interface Env extends AuthEnv {
  TENANT_RATE_LIMITER: DurableObjectNamespace<TenantRateLimiter>;
}
