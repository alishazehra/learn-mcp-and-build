import type { AuthEnv } from "./auth";
import type { TenantDatabaseEnv } from "./tenant-router";
import type { TenantStorageEnv } from "./tenant-storage";
import type { UserState } from "./user-state";

export type Env = AuthEnv & TenantDatabaseEnv & TenantStorageEnv & {
  REQUEST_STATE_HMAC_SECRET: string;
  USER_STATE: DurableObjectNamespace<UserState>;
  COMPANY_USAGE: DurableObjectNamespace<import("./company-usage").CompanyUsage>;
  AI: Ai;
  CACHE: KVNamespace;
  // Absent in the development environment, where the import runs directly.
  IMPORT_QUEUE?: Queue<import("./import-queue").ImportMessage>;
  IMPORT_DLQ?: Queue<import("./import-queue").ImportMessage>;
  EMBEDDING_MODE?: string;
  STRIPE_SECRET_KEY: string;
  STRIPE_WEBHOOK_SECRET: string;
};
