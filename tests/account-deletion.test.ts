import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WELCOME_MESSAGE } from "../src/lib/chief";
import type { PersistedState } from "../src/lib/types";

// Point the database at a throwaway file BEFORE the singleton is created.
process.env.ATLAS_DB_PATH = path.join(
  mkdtempSync(path.join(tmpdir(), "atlas-test-")),
  "atlas-test.db",
);

type Db = typeof import("../src/lib/db");
let db: Db | null = null;

async function getDb(): Promise<Db> {
  if (!db) {
    db = await import("../src/lib/db");
  }
  return db;
}

function seedState(over: Partial<PersistedState> = {}): PersistedState {
  return {
    mails: [],
    events: [],
    tasks: [
      { id: "t-b", title: "User B task", due: "Today", urgency: "high", done: false },
    ],
    objectives: [],
    files: [],
    checkins: [],
    notifications: [],
    chat: [WELCOME_MESSAGE],
    drafts: [],
    ...over,
  };
}

test("deleteUserAccount removes all records, revokes sessions, spares other users", async () => {
  const {
    createUser,
    createSession,
    getSessionUser,
    saveUserState,
    loadUserState,
    deleteUserAccount,
    verifyCredentials,
    saveGoogleTokens,
    loadGoogleTokens,
  } = await getDb();

  const a = await createUser("Alice Test", "alice@example.com", "longpassword1");
  const b = await createUser("Bob Test", "bob@example.com", "longpassword2");
  assert.ok(a.ok && b.ok, "both users created");
  if (!a.ok || !b.ok) return;

  await saveUserState(a.user.id, seedState());
  await saveUserState(b.user.id, seedState());
  await saveGoogleTokens(a.user.id, {
    accessToken: "atk",
    refreshToken: "rtk",
    expiresAt: Date.now() + 3600_000,
    scope: "gmail.readonly",
  });
  const tokenA = await createSession(a.user.id);
  const tokenB = await createSession(b.user.id);

  assert.equal(await deleteUserAccount(a.user.id), true);

  // Session revoked: the token no longer resolves to any user.
  assert.equal(await getSessionUser(tokenA), null);

  // All personal data gone.
  assert.equal(await loadUserState(a.user.id), null);
  assert.equal(await loadGoogleTokens(a.user.id), null);
  assert.equal((await verifyCredentials("alice@example.com", "longpassword1")).ok, false);

  // Other user untouched: state, session, credentials all intact.
  const bState = await loadUserState(b.user.id);
  assert.ok(bState, "user B state intact");
  assert.equal(bState.tasks[0].title, "User B task");
  const bUser = await getSessionUser(tokenB);
  assert.ok(bUser, "user B session survives");
  assert.equal(bUser.email, "bob@example.com");
  assert.equal((await verifyCredentials("bob@example.com", "longpassword2")).ok, true);
});

test("deleteUserAccount is a safe no-op for an already-deleted user", async () => {
  const { createUser, deleteUserAccount, verifyCredentials } = await getDb();

  const u = await createUser("Carol Test", "carol@example.com", "longpassword3");
  assert.ok(u.ok, "user created");
  if (!u.ok) return;
  assert.equal(await deleteUserAccount(u.user.id), true);
  assert.equal(await deleteUserAccount(u.user.id), false);
  await assert.doesNotReject(() => deleteUserAccount(u.user.id));
  assert.equal((await verifyCredentials("carol@example.com", "longpassword3")).ok, false);
});

test("a second user's deletion never deletes shared rows of the first", async () => {
  const { createUser, saveUserState, loadUserState, createSession, getSessionUser, deleteUserAccount } =
    await getDb();

  const u1 = await createUser("Dave Test", "dave@example.com", "longpassword4");
  const u2 = await createUser("Eve Test", "eve@example.com", "longpassword5");
  assert.ok(u1.ok && u2.ok);
  if (!u1.ok || !u2.ok) return;
  await saveUserState(u1.user.id, seedState());
  const t1 = await createSession(u1.user.id);
  await deleteUserAccount(u2.user.id);
  assert.notEqual(await getSessionUser(t1), null);
  assert.notEqual(await loadUserState(u1.user.id), null);
});
