import type { TenantContext } from "./tenant.ts";
import { companyScopedKey } from "./tenant.ts";

export type ImportJobStatus = {
  jobId: string;
  status: "queued" | "running" | "complete" | "failed";
  summary?: string;
  imported?: number;
  failed?: Array<{ line: number; reason: string }>;
  updatedAt: string;
};

type JobEnv = { CACHE: KVNamespace };
type TenantRef = Pick<TenantContext, "orgId">;

const JOB_TTL_SECONDS = 24 * 60 * 60;

/** Tenant-scoped job key: one company can never read another's import. */
export function importJobKey(tenant: TenantRef, jobId: string): string {
  return companyScopedKey(tenant.orgId, "import", jobId);
}

export async function saveImportJob(env: JobEnv, tenant: TenantRef, job: ImportJobStatus): Promise<void> {
  await env.CACHE.put(importJobKey(tenant, job.jobId), JSON.stringify(job), { expirationTtl: JOB_TTL_SECONDS });
}

/** Returns null for a missing job, a KV failure, or another company's job ID. */
export async function readImportJob(env: JobEnv, tenant: TenantRef, jobId: string): Promise<ImportJobStatus | null> {
  try {
    return await env.CACHE.get(importJobKey(tenant, jobId), "json") as ImportJobStatus | null;
  } catch {
    return null;
  }
}
