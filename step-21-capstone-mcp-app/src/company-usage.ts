import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import { companyUsageName } from "./tenant";

export type UsageCounts = { month: string; calls: number; reports: number };
export type UsageDecision = UsageCounts & { allowed: boolean; reason?: "call_limit" | "report_limit" };

const monthOf = (now: number) => new Date(now).toISOString().slice(0, 7);
const usageKey = (now: number) => `usage:${monthOf(now)}`;

/**
 * One object per company, named from the verified company ID, so a company's
 * usage can never count against another's. Storage is keyed by month, and the
 * object is single-threaded, so concurrent calls are counted one at a time.
 */
export class CompanyUsage extends DurableObject<Env> {
  private async read(now: number): Promise<{ calls: number; reports: number }> {
    return await this.ctx.storage.get<{ calls: number; reports: number }>(usageKey(now)) ?? { calls: 0, reports: 0 };
  }

  async peek(now = Date.now()): Promise<UsageCounts> {
    return { month: monthOf(now), ...await this.read(now) };
  }

  /** Counts one tool call, refusing when the company is already at its call limit. */
  async consumeCall(input: { callsLimit: number | null; now?: number }): Promise<UsageDecision> {
    const now = input.now ?? Date.now();
    return this.ctx.storage.transaction(async (txn) => {
      const key = usageKey(now);
      const counts = await txn.get<{ calls: number; reports: number }>(key) ?? { calls: 0, reports: 0 };
      if (input.callsLimit !== null && counts.calls >= input.callsLimit) {
        return { month: monthOf(now), ...counts, allowed: false, reason: "call_limit" as const };
      }
      const next = { ...counts, calls: counts.calls + 1 };
      await txn.put(key, next);
      return { month: monthOf(now), ...next, allowed: true };
    });
  }

  async checkReport(input: { reportsLimit: number | null; now?: number }): Promise<UsageDecision> {
    const now = input.now ?? Date.now();
    const counts = await this.read(now);
    const allowed = input.reportsLimit === null || counts.reports < input.reportsLimit;
    return { month: monthOf(now), ...counts, allowed, ...(allowed ? {} : { reason: "report_limit" as const }) };
  }

  /** Reserves one report slot after the user confirmed the cost. */
  async consumeReport(input: { reportsLimit: number | null; now?: number }): Promise<UsageDecision> {
    const now = input.now ?? Date.now();
    return this.ctx.storage.transaction(async (txn) => {
      const key = usageKey(now);
      const counts = await txn.get<{ calls: number; reports: number }>(key) ?? { calls: 0, reports: 0 };
      if (input.reportsLimit !== null && counts.reports >= input.reportsLimit) {
        return { month: monthOf(now), ...counts, allowed: false, reason: "report_limit" as const };
      }
      const next = { ...counts, reports: counts.reports + 1 };
      await txn.put(key, next);
      return { month: monthOf(now), ...next, allowed: true };
    });
  }
}

export function getCompanyUsageStub(env: Env, orgId: string): DurableObjectStub<CompanyUsage> {
  return env.COMPANY_USAGE.get(env.COMPANY_USAGE.idFromName(companyUsageName(orgId)));
}
