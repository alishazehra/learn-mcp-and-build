import type { AuthEnv } from "./auth";
import type { TenantDatabaseEnv } from "./tenant-router";
import type { TenantStorageEnv } from "./tenant-storage";
import type { SalesReportParams } from "./sales-report-types";
import type { UserState } from "./user-state";
import type { BusinessEventMessage } from "./event-delivery-core";

export type Env = AuthEnv & TenantDatabaseEnv & TenantStorageEnv & {
  REQUEST_STATE_HMAC_SECRET: string;
  USER_STATE: DurableObjectNamespace<UserState>;
  COMPANY_USAGE: DurableObjectNamespace<import("./company-usage").CompanyUsage>;
  SALES_REPORTS: Workflow<SalesReportParams>;
  BUSINESS_EVENTS: Queue<BusinessEventMessage>;
  AI: Ai;
  EMBEDDING_MODE?: string;
  STRIPE_SECRET_KEY: string;
  STRIPE_WEBHOOK_SECRET: string;
};
