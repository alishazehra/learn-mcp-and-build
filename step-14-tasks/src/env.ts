import type { AuthEnv } from "./auth";
import type { TenantDatabaseEnv } from "./tenant-router";
import type { TenantStorageEnv } from "./tenant-storage";
import type { SalesReportParams } from "./sales-report-types";
import type { UserState } from "./user-state";

export type Env = AuthEnv & TenantDatabaseEnv & TenantStorageEnv & {
  USER_STATE: DurableObjectNamespace<UserState>;
  SALES_REPORTS: Workflow<SalesReportParams>;
  AI: Ai;
  EMBEDDING_MODE?: string;
};
