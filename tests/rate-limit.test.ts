import { before, test } from "node:test";
import assert from "node:assert/strict";

process.env.ATLAS_DB_PATH = "memory://";

let rl: typeof import("../src/lib/rateLimit");
let dbm: typeof import("../src/lib/db");

before(async () => {
  rl = await import("../src/lib/rateLimit");
  dbm = await import("../src/lib/db");
});


test("Postgres store counts concurrent hits atomically", async () => {
  rl.setRateLimitStoreForTests(null);
  const store = rl.rateLimitStore();
  const now = Date.now();
  const results = await Promise.all(
    Array.from({ length: 25 }, () => store.hit("t:concurrent", 60_000, now)),
  );
  const counts = results.map((r) => r.count).sort((a, b) => a - b);
  assert.deepEqual(counts, Array.from({ length: 25 }, (_, i) => i + 1));
  const rows = await dbm.dbQuery("SELECT count FROM rate_limits WHERE key = ?", ["t:concurrent"]);
  assert.equal(Number(rows[0].count), 25);
});

test("an expired window resets to one in the same statement", async () => {
  rl.setRateLimitStoreForTests(null);
  const store = rl.rateLimitStore();
  const t0 = 1_000_000;
  await store.hit("t:window", 1000, t0);
  await store.hit("t:window", 1000, t0 + 10);
  const after = await store.hit("t:window", 1000, t0 + 5000);
  assert.equal(after.count, 1);
  assert.equal(after.resetAt, t0 + 5000 + 1000);
});

test("consume allows max requests per window then blocks with Retry-After", async () => {
  rl.setRateLimitStoreForTests(null);
  for (let i = 0; i < 3; i++) {
    assert.equal((await rl.consume("t:consume", 3, 60_000)).allowed, true);
  }
  const blocked = await rl.consume("t:consume", 3, 60_000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 1 && blocked.retryAfterSec <= 60);
});

test("isBlocked / registerFailure / clearFailures share state across callers", async () => {
  rl.setRateLimitStoreForTests(null);
  for (let i = 0; i < 5; i++) await rl.registerFailure("t:login", 60_000);
  assert.equal((await rl.isBlocked("t:login", 5)).blocked, true);
  assert.equal((await rl.isBlocked("t:login", 6)).blocked, false);
  await rl.clearFailures("t:login");
  assert.equal((await rl.isBlocked("t:login", 1)).blocked, false);
});

test("memory store is a test-only fallback and is refused in production", async () => {
  const env = process.env as Record<string, string | undefined>;
  const prevStore = env.ATLAS_RATE_LIMIT_STORE;
  const prevEnv = env.NODE_ENV;
  try {
    env.ATLAS_RATE_LIMIT_STORE = "memory";
    rl.setRateLimitStoreForTests(null);
    const mem = rl.rateLimitStore();
    assert.equal((await mem.hit("m", 1000, 0)).count, 1);
    assert.equal((await mem.hit("m", 1000, 1)).count, 2);

    env.NODE_ENV = "production";
    rl.setRateLimitStoreForTests(null);
    assert.throws(() => rl.rateLimitStore(), /tests only/);
  } finally {
    env.ATLAS_RATE_LIMIT_STORE = prevStore;
    env.NODE_ENV = prevEnv;
    rl.setRateLimitStoreForTests(null);
  }
});

test("clientIp prefers the platform header on Vercel and the rightmost hop otherwise", () => {
  const req = (h: Record<string, string>) => new Request("http://x/", { headers: h });
  assert.equal(rl.clientIp(req({ "x-forwarded-for": "6.6.6.6, 1.2.3.4" })), "1.2.3.4");
  process.env.VERCEL = "1";
  try {
    assert.equal(rl.clientIp(req({ "x-forwarded-for": "6.6.6.6", "x-real-ip": "9.9.9.9" })), "9.9.9.9");
  } finally {
    delete process.env.VERCEL;
  }
});
