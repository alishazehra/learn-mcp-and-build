import type { AuthEnv } from "./auth";
import type { TenantRateLimiter } from "./tenant-rate-limiter";

export interface Env extends AuthEnv {
  DATABASE_URL: string;
  RATE_LIMIT_PER_MINUTE: string;
  TENANT_RATE_LIMITER: DurableObjectNamespace<TenantRateLimiter>;
}
