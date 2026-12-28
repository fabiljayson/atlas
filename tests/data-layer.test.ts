import { before, test } from "node:test";
import assert from "node:assert/strict";

// Regression guard for the Dec 14 2026 production build failure: commit 75129d9
// replaced the Postgres data layer with an older node:sqlite version and dropped
// exports the app imports (hasGoogleTokens), so `next build` failed on Vercel.
process.env.ATLAS_DB_PATH = "memory://";

let db: typeof import("../src/lib/db");

before(async () => {
  db = await import("../src/lib/db");
});

test("db exposes every function the app imports, all async (Postgres layer)", () => {
  for (const name of [
    "createUser",
    "verifyCredentials",
    "createSession",
    "getSessionUser",
    "destroySession",
    "loadUserState",
    "saveUserState",
    "getOrCreateUserState",
    "saveGoogleTokens",
    "loadGoogleTokens",
    "hasGoogleTokens",
    "deleteGoogleTokens",
    "deleteUserAccount",
  ] as const) {
    assert.equal(typeof db[name], "function", `${name} is exported`);
  }
});

test("partial state saves keep the other slices", async () => {
  const u = await db.createUser("Slice Test", "slice@example.com", "longpassword1");
  assert.ok(u.ok);
  if (!u.ok) return;
  const base = await db.getOrCreateUserState(u.user.id);
  await db.saveUserState(u.user.id, {
    tasks: [{ id: "t1", title: "Keep me", due: "Today", urgency: "high", done: false }],
  });
  await db.saveUserState(u.user.id, { objectives: [] });
  const after = await db.loadUserState(u.user.id);
  assert.equal(after?.tasks[0].title, "Keep me");
  assert.deepEqual(after?.chat, base.chat);
});

test("a corrupt slice falls back to its default instead of failing the load", async () => {
  const u = await db.createUser("Corrupt Test", "corrupt@example.com", "longpassword1");
  assert.ok(u.ok);
  if (!u.ok) return;
  await db.getOrCreateUserState(u.user.id);
  await db.rawQueryForTests("UPDATE user_state SET data = ? WHERE user_id = ? AND slice = ?", [
    "{not json",
    u.user.id,
    "tasks",
  ]);
  const state = await db.loadUserState(u.user.id);
  assert.deepEqual(state?.tasks, []);
});

test("duplicate signup is a clean conflict, not a crash", async () => {
  const first = await db.createUser("Dup", "dup@example.com", "longpassword1");
  assert.ok(first.ok);
  const results = await Promise.all([
    db.createUser("Dup2", "DUP2@example.com", "longpassword1"),
    db.createUser("Dup2", "dup2@example.com", "longpassword1"),
  ]);
  assert.equal(results.filter((r) => r.ok).length, 1);
  const second = await db.createUser("Dup", "Dup@Example.com", "longpassword1");
  assert.equal(second.ok, false);
});
