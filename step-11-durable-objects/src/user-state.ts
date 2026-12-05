import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import { addDraftLine, consumeWriteCallAtomically, draftMatchesSnapshot, userStateName } from "./user-state-core";

export type DraftLine = { productId: string; quantity: number };
export type Draft = { draftId: string; items: DraftLine[]; updatedAt: number };
export type RateLimitResult = { allowed: boolean; retryAfterSeconds: number; retryAt: number };
export type Submission = { draftId: string; orderJson: string };

const draftKey = "draft";
const submissionKey = "last_submission";

export class UserState extends DurableObject<Env> {
  async consumeWrite(now = Date.now()): Promise<RateLimitResult> {
    return consumeWriteCallAtomically(this.ctx.storage, now);
  }

  async addToDraft(productId: string, quantity: number): Promise<Draft> {
    const draft = await this.ctx.storage.transaction(async (txn) => {
      const next = addDraftLine(await txn.get<Draft>(draftKey) ?? null, productId, quantity, Date.now());
      await txn.put(draftKey, next);
      return next;
    });
    await this.ctx.storage.setAlarm(draft.updatedAt + 24 * 60 * 60 * 1000);
    return draft;
  }

  async viewDraft(): Promise<Draft | null> {
    return (await this.ctx.storage.get<Draft>(draftKey)) ?? null;
  }

  async clearDraft(): Promise<void> {
    await this.ctx.storage.delete(draftKey);
    await this.ctx.storage.deleteAlarm();
  }

  async clearDraftIfUnchanged(draftId: string, updatedAt: number): Promise<boolean> {
    const cleared = await this.ctx.storage.transaction(async (txn) => {
      if (!draftMatchesSnapshot(await txn.get<Draft>(draftKey) ?? null, draftId, updatedAt)) return false;
      await txn.delete(draftKey);
      return true;
    });
    if (cleared) await this.ctx.storage.deleteAlarm().catch(() => undefined);
    return cleared;
  }

  async lastSubmission(): Promise<Submission | null> {
    return (await this.ctx.storage.get<Submission>(submissionKey)) ?? null;
  }

  async completeSubmission(draftId: string, updatedAt: number, orderJson: string): Promise<void> {
    let cleared = false;
    await this.ctx.storage.transaction(async (txn) => {
      await txn.put(submissionKey, { draftId, orderJson } satisfies Submission);
      const currentDraft = await txn.get<Draft>(draftKey) ?? null;
      if (draftMatchesSnapshot(currentDraft, draftId, updatedAt)) {
        await txn.delete(draftKey);
        cleared = true;
      }
    });
    if (cleared) await this.ctx.storage.deleteAlarm().catch(() => undefined);
  }

  async alarm(): Promise<void> {
    const draft = await this.viewDraft();
    if (!draft) return;
    const expiresAt = draft.updatedAt + 24 * 60 * 60 * 1000;
    if (expiresAt <= Date.now()) await this.clearDraftIfUnchanged(draft.draftId, draft.updatedAt);
    else await this.ctx.storage.setAlarm(expiresAt);
  }
}

export function getUserStateStub(env: Env, orgId: string, userId: string): DurableObjectStub<UserState> {
  return env.USER_STATE.get(env.USER_STATE.idFromName(userStateName(orgId, userId)));
}
