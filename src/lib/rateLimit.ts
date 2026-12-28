import { dbQuery } from "./db";

/**
 * Fixed-window rate limits.
 *
 * Production uses a shared Postgres table (`rate_limits`) so every serverless
 * instance sees the same counters. Each hit is one atomic upsert: a stale
 * window is reset and a live one is incremented inside the same statement, so
 * concurrent requests cannot both read "0" and slip through.
 *
 * ATLAS_RATE_LIMIT_STORE=memory switches to a per-process Map. It exists for
 * unit tests only and is refused in production.
 */

export interface RateLimitStore {
  /** Count one hit and return the window's count after the hit. */
  hit(key: string, windowMs: number, now: number): Promise<{ count: number; resetAt: number }>;
  /** Read the current window without counting. */
  peek(key: string, now: number): Promise<{ count: number; resetAt: number } | null>;
  clear(key: string): Promise<void>;
}

class MemoryStore implements RateLimitStore {
  private buckets = new Map<string, { count: number; resetAt: number }>();

  private sweep(now: number) {
    if (this.buckets.size < 500) return;
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
  }

  async hit(key: string, windowMs: number, now: number) {
    this.sweep(now);
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      const fresh = { count: 1, resetAt: now + windowMs };
      this.buckets.set(key, fresh);
      return { ...fresh };
    }
    bucket.count += 1;
    return { ...bucket };
  }

  async peek(key: string, now: number) {
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) return null;
    return { ...bucket };
  }

  async clear(key: string) {
    this.buckets.delete(key);
  }
}

class PostgresStore implements RateLimitStore {
  async hit(key: string, windowMs: number, now: number) {
    const resetAt = now + windowMs;
    const rows = await dbQuery(
      `INSERT INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?)
       ON CONFLICT (key) DO UPDATE SET
         count = CASE WHEN rate_limits.reset_at <= ? THEN 1 ELSE rate_limits.count + 1 END,
         reset_at = CASE WHEN rate_limits.reset_at <= ? THEN ? ELSE rate_limits.reset_at END
       RETURNING count, reset_at`,
      [key, resetAt, now, now, resetAt],
    );
    // Opportunistic cleanup so the table does not grow without bound.
    if (Math.random() < 0.01) {
      await dbQuery("DELETE FROM rate_limits WHERE reset_at <= ?", [now]).catch(() => {});
    }
    return { count: Number(rows[0].count), resetAt: Number(rows[0].reset_at) };
  }

  async peek(key: string, now: number) {
    const rows = await dbQuery("SELECT count, reset_at FROM rate_limits WHERE key = ?", [key]);
    const row = rows[0];
    if (!row || Number(row.reset_at) <= now) return null;
    return { count: Number(row.count), resetAt: Number(row.reset_at) };
  }

  async clear(key: string) {
    await dbQuery("DELETE FROM rate_limits WHERE key = ?", [key]);
  }
}

let store: RateLimitStore | null = null;

export function rateLimitStore(): RateLimitStore {
  if (store) return store;
  const wanted = (process.env.ATLAS_RATE_LIMIT_STORE ?? "postgres").toLowerCase();
  if (wanted === "memory") {
    if (process.env.NODE_ENV === "production") {
      throw new Error("ATLAS_RATE_LIMIT_STORE=memory is for tests only and is refused in production.");
    }
    store = new MemoryStore();
  } else {
    store = new PostgresStore();
  }
  return store;
}

/** Test hook: swap or reset the store. */
export function setRateLimitStoreForTests(next: RateLimitStore | null): void {
  store = next;
}

export function createMemoryStore(): RateLimitStore {
  return new MemoryStore();
}

function retryAfter(resetAt: number, now: number): number {
  return Math.max(1, Math.ceil((resetAt - now) / 1000));
}

/** Is this key over `max` failures in its current window? Does not count. */
export async function isBlocked(
  key: string,
  max: number,
): Promise<{ blocked: boolean; retryAfterSec: number }> {
  const now = Date.now();
  const bucket = await rateLimitStore().peek(key, now);
  if (bucket && bucket.count >= max) {
    return { blocked: true, retryAfterSec: retryAfter(bucket.resetAt, now) };
  }
  return { blocked: false, retryAfterSec: 0 };
}

/** Record one failure (or one attempt) against a key. */
export async function registerFailure(key: string, windowMs: number): Promise<void> {
  await rateLimitStore().hit(key, windowMs, Date.now());
}

export async function clearFailures(key: string): Promise<void> {
  await rateLimitStore().clear(key);
}

/**
 * Count one request against a fixed window and report whether it may proceed.
 * Unlike isBlocked + registerFailure this is a request counter, so it can guard
 * cost-bearing endpoints and email-sending endpoints.
 */
export async function consume(
  key: string,
  max: number,
  windowMs: number,
): Promise<{ allowed: boolean; retryAfterSec: number }> {
  const now = Date.now();
  const bucket = await rateLimitStore().hit(key, windowMs, now);
  if (bucket.count > max) {
    return { allowed: false, retryAfterSec: retryAfter(bucket.resetAt, now) };
  }
  return { allowed: true, retryAfterSec: 0 };
}

/**
 * Client address for rate-limit keys.
 *
 * On Vercel, x-real-ip is set by the platform edge and cannot be forged by the
 * caller, so it is preferred. Otherwise a proxy that appends the observed peer
 * to X-Forwarded-For puts the real client last, so the rightmost entry is the
 * trustworthy one. A direct connection falls back to a shared bucket.
 */
export function clientIp(request: Request): string {
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp && process.env.VERCEL) return realIp;
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const hops = forwarded
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    if (hops.length > 0) return hops[hops.length - 1];
  }
  return realIp || "direct";
}
