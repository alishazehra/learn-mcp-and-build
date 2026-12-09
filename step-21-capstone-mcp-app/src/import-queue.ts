import type { Env } from "./env.ts";
import { importPriceListRows, importSummary, parsePriceListCsv, type ImportResult, type ParsedRow, type RowFailure } from "./db/imports.ts";
import { readImportJob, saveImportJob, type ImportJobStatus } from "./import-jobs.ts";
import { hasTenantRole, resolveTenant, TenantResolutionError } from "./tenant.ts";
import { withTenantDatabase } from "./tenant-router.ts";

/** One queued price-list import. The company and user come from the verified tool call. */
export type ImportMessage = {
  version: 1;
  orgId: string;
  userId: string;
  jobId: string;
  csv: string;
};

type JobEnv = { CACHE: KVNamespace };
type TenantRef = { orgId: string };

export function parseImportMessage(value: unknown): ImportMessage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const message = value as Partial<ImportMessage>;
  if (message.version !== 1) return undefined;
  if (typeof message.orgId !== "string" || message.orgId.length === 0) return undefined;
  if (typeof message.userId !== "string" || message.userId.length === 0) return undefined;
  if (typeof message.jobId !== "string" || message.jobId.length === 0) return undefined;
  if (typeof message.csv !== "string" || message.csv.length === 0) return undefined;
  return message as ImportMessage;
}

/** Best-effort status update: a KV failure must never fail the import itself. */
async function updateJob(
  jobs: JobEnv,
  tenant: TenantRef,
  jobId: string,
  patch: Partial<Omit<ImportJobStatus, "jobId" | "updatedAt">>,
): Promise<void> {
  try {
    const current = await readImportJob(jobs, tenant, jobId);
    await saveImportJob(jobs, tenant, {
      jobId,
      status: patch.status ?? current?.status ?? "running",
      summary: patch.summary ?? current?.summary,
      imported: patch.imported ?? current?.imported,
      failed: patch.failed ?? current?.failed,
      updatedAt: new Date().toISOString(),
    });
  } catch {
    // The job keeps its previous status; the 24-hour TTL cleans it up.
  }
}

export type ImportDeps = {
  jobs: JobEnv;
  /** Re-checks the database right now, because a queued message can outlive a demotion. */
  stillManager: (orgId: string, userId: string) => Promise<boolean>;
  runImport: (orgId: string, userId: string, rows: readonly ParsedRow[]) => Promise<ImportResult>;
};

/**
 * Processes one message. Returns "ack" when there is nothing to retry (finished,
 * refused or invalid) and "retry" for a transient failure such as the database
 * being down. After the queue's retries run out, the DLQ records the failure.
 */
export async function handleImportMessage(message: ImportMessage, deps: ImportDeps): Promise<"ack" | "retry"> {
  const tenant = { orgId: message.orgId };
  try {
    const manager = await deps.stillManager(message.orgId, message.userId);
    if (!manager) {
      await updateJob(deps.jobs, tenant, message.jobId, {
        status: "failed",
        summary: "Import refused: the user is no longer a manager of this company.",
      });
      return "ack";
    }

    let parsed: ReturnType<typeof parsePriceListCsv>;
    try {
      parsed = parsePriceListCsv(message.csv);
    } catch (error) {
      await updateJob(deps.jobs, tenant, message.jobId, {
        status: "failed",
        summary: error instanceof Error ? error.message : "The CSV is invalid.",
      });
      return "ack";
    }

    await updateJob(deps.jobs, tenant, message.jobId, { status: "running" });
    const result = await deps.runImport(message.orgId, message.userId, parsed.rows);
    const failed: RowFailure[] = [...parsed.failures, ...result.failed];
    await updateJob(deps.jobs, tenant, message.jobId, {
      status: "complete",
      summary: importSummary({ imported: result.imported, failed }),
      imported: result.imported,
      failed,
    });
    return "ack";
  } catch {
    return "retry";
  }
}

const DEAD_LETTER_REASON =
  "The import failed after 3 retries and was moved to the dead-letter queue. Retry with a smaller CSV or ask an operator to check the queue.";

/** Queue entry point, wired as the Worker's queue handler. */
export async function consumeImportQueue(batch: MessageBatch<ImportMessage>, env: Env): Promise<void> {
  const isDeadLetter = batch.queue.endsWith("-dlq");
  for (const message of batch.messages) {
    const parsed = parseImportMessage(message.body);
    if (!parsed) {
      message.ack();
      continue;
    }
    if (isDeadLetter) {
      await updateJob(env, { orgId: parsed.orgId }, parsed.jobId, {
        status: "failed",
        summary: DEAD_LETTER_REASON,
      });
      message.ack();
      continue;
    }
    const outcome = await handleImportMessage(parsed, depsFromEnv(env));
    if (outcome === "ack") message.ack();
    else message.retry({ delaySeconds: retryDelay(message.attempts) });
  }
}

function depsFromEnv(env: Env): ImportDeps {
  return {
    jobs: env,
    stillManager: async (orgId, userId) => {
      try {
        const tenant = await resolveTenant({ sub: userId, reference_id: orgId }, env.AUTH_DB);
        return tenant.orgId === orgId && tenant.userId === userId && hasTenantRole(tenant, "admin");
      } catch (error) {
        if (error instanceof TenantResolutionError) return false;
        throw error;
      }
    },
    runImport: async (orgId, userId, rows) => {
      // The tenant comes from the database, never from the message alone.
      const tenant = await resolveTenant({ sub: userId, reference_id: orgId }, env.AUTH_DB);
      if (tenant.orgId !== orgId || tenant.userId !== userId) {
        throw new Error("Import message does not match the verified tenant.");
      }
      return withTenantDatabase(env, tenant, (client) => importPriceListRows(client, orgId, userId, rows));
    },
  };
}

function retryDelay(attempts: number): number {
  return Math.min(60, 2 ** Math.max(0, attempts - 1));
}

export type StartImportDeps = {
  jobs: JobEnv;
  queue?: Queue<ImportMessage>;
  orgId: string;
  userId: string;
  csv: string;
  /** Runs the import in the request when the queue is unavailable and the CSV is small. */
  runDirect: (rows: readonly ParsedRow[]) => Promise<ImportResult>;
  jobId?: string;
};

export type StartImportOutcome =
  | { ok: true; jobId: string; mode: "queued" | "direct"; summary?: string; imported?: number; failed?: RowFailure[] }
  | { ok: false; error: string };

/**
 * Validates the CSV, records a job, then queues it. Only a CSV under 50 data
 * rows may fall back to a direct import when the queue send fails.
 */
export async function startCsvImport(deps: StartImportDeps): Promise<StartImportOutcome> {
  let parsed: ReturnType<typeof parsePriceListCsv>;
  try {
    parsed = parsePriceListCsv(deps.csv);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "The CSV is invalid." };
  }
  const rowCount = parsed.rows.length + parsed.failures.length;
  if (rowCount === 0) return { ok: false, error: "The CSV has a header but no data rows." };

  const jobId = deps.jobId ?? crypto.randomUUID();
  const tenant = { orgId: deps.orgId };
  try {
    await saveImportJob(deps.jobs, tenant, { jobId, status: "queued", updatedAt: new Date().toISOString() });
  } catch {
    return { ok: false, error: "Could not create the import job. Retry the request." };
  }

  if (deps.queue) {
    try {
      await deps.queue.send({ version: 1, orgId: deps.orgId, userId: deps.userId, jobId, csv: deps.csv });
      return { ok: true, jobId, mode: "queued" };
    } catch {
      // Fall through: a small CSV can still be imported in this request.
    }
  }

  if (rowCount >= 50) {
    await updateJob(deps.jobs, tenant, jobId, {
      status: "failed",
      summary: "The import queue is unavailable and this CSV is 50 rows or more, too large for a direct import.",
    });
    return { ok: false, error: "The import queue is unavailable and this CSV is 50 rows or more. Retry later." };
  }

  try {
    const result = await deps.runDirect(parsed.rows);
    const failed: RowFailure[] = [...parsed.failures, ...result.failed];
    const summary = importSummary({ imported: result.imported, failed });
    await updateJob(deps.jobs, tenant, jobId, {
      status: "complete",
      summary,
      imported: result.imported,
      failed,
    });
    return { ok: true, jobId, mode: "direct", summary, imported: result.imported, failed };
  } catch {
    await updateJob(deps.jobs, tenant, jobId, { status: "failed", summary: "The direct import failed." });
    return { ok: false, error: "The direct import failed. Retry the request." };
  }
}
