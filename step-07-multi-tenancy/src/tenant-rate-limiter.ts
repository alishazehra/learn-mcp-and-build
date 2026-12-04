import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";

export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
};

type RateWindowRow = {
  window_started_at: number;
  request_count: number;
};

/** Retained for deployed Durable Object compatibility; new requests use the KV binding. */
export class TenantRateLimiter extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  consume(limit: number, windowMs: number, now: number): RateLimitResult {
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS rate_window (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        window_started_at INTEGER NOT NULL,
        request_count INTEGER NOT NULL
      )`,
    );

    const cutoff = now - windowMs;
    const row = this.ctx.storage.sql
      .exec<RateWindowRow>(
        `INSERT INTO rate_window (singleton, window_started_at, request_count)
         VALUES (1, ?, 1)
         ON CONFLICT (singleton) DO UPDATE SET
           window_started_at = CASE
             WHEN rate_window.window_started_at <= ? THEN excluded.window_started_at
             ELSE rate_window.window_started_at
           END,
           request_count = CASE
             WHEN rate_window.window_started_at <= ? THEN 1
             ELSE rate_window.request_count + 1
           END
         RETURNING window_started_at, request_count`,
        now,
        cutoff,
        cutoff,
      )
      .one();

    const allowed = row.request_count <= limit;
    const retryAfterSeconds = Math.max(1, Math.ceil((row.window_started_at + windowMs - now) / 1000));
    return {
      allowed,
      remaining: Math.max(0, limit - row.request_count),
      retryAfterSeconds: allowed ? 0 : retryAfterSeconds,
    };
  }
}
