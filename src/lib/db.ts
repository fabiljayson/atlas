import { createClient, type Client, type InStatement } from "@libsql/client";
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import path from "node:path";
import { WELCOME_MESSAGE } from "./chief";
import { decryptNullable, decryptSecret, encryptNullable, encryptSecret } from "./crypto";
import { PERSISTED_SLICES, type PersistedState } from "./types";

/**
 * Database: libSQL (SQLite-compatible).
 * - Production / serverless: set TURSO_DATABASE_URL (libsql://...) and TURSO_AUTH_TOKEN.
 * - Local dev and tests: falls back to a file, ATLAS_DB_PATH or ./atlas.db.
 * Same SQL, same schema in both.
 */
function databaseUrl(): string {
  if (process.env.TURSO_DATABASE_URL) return process.env.TURSO_DATABASE_URL;
  const file = process.env.ATLAS_DB_PATH || path.join(process.cwd(), "atlas.db");
  return `file:${file}`;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
  CREATE TABLE IF NOT EXISTS user_state (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    slice TEXT NOT NULL,
    data TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, slice)
  );
  CREATE TABLE IF NOT EXISTS google_tokens (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    access_token TEXT NOT NULL,
    refresh_token TEXT,
    expires_at INTEGER NOT NULL,
    scope TEXT NOT NULL
  );
`;

declare global {
  var __atlasDb: Promise<Client> | undefined;
}

function getDb(): Promise<Client> {
  if (!globalThis.__atlasDb) {
    globalThis.__atlasDb = (async () => {
      const client = createClient({
        url: databaseUrl(),
        authToken: process.env.TURSO_AUTH_TOKEN,
      });
      if (databaseUrl().startsWith("file:")) {
        await client.execute("PRAGMA journal_mode = WAL");
      }
      await client.execute("PRAGMA foreign_keys = ON");
      await client.executeMultiple(SCHEMA);
      return client;
    })();
    // Let a failed init be retried on the next call instead of caching the rejection.
    globalThis.__atlasDb.catch(() => {
      globalThis.__atlasDb = undefined;
    });
  }
  return globalThis.__atlasDb;
}

function hashPassword(password: string, salt: Buffer): string {
  return scryptSync(password, salt, 64).toString("hex");
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export interface SessionUser {
  id: number;
  name: string;
  email: string;
}

export async function createUser(
  name: string,
  email: string,
  password: string,
): Promise<{ ok: true; user: SessionUser } | { ok: false; error: string }> {
  const db = await getDb();
  const normalized = email.trim().toLowerCase();
  const existing = await db.execute({ sql: "SELECT id FROM users WHERE email = ?", args: [normalized] });
  if (existing.rows.length > 0) {
    return { ok: false, error: "An account with that email already exists." };
  }

  const salt = randomBytes(16);
  const info = await db.execute({
    sql: "INSERT INTO users (name, email, password_hash, salt) VALUES (?, ?, ?, ?)",
    args: [name.trim(), normalized, hashPassword(password, salt), salt.toString("hex")],
  });

  return {
    ok: true,
    user: { id: Number(info.lastInsertRowid), name: name.trim(), email: normalized },
  };
}

export async function verifyCredentials(
  email: string,
  password: string,
): Promise<{ ok: true; user: SessionUser } | { ok: false; error: string }> {
  const db = await getDb();
  const res = await db.execute({
    sql: "SELECT id, name, email, password_hash, salt FROM users WHERE email = ?",
    args: [email.trim().toLowerCase()],
  });
  const row = res.rows[0];
  if (!row) return { ok: false, error: "Invalid email or password." };

  const salt = Buffer.from(String(row.salt), "hex");
  const candidate = Buffer.from(hashPassword(password, salt), "hex");
  const stored = Buffer.from(String(row.password_hash), "hex");

  if (candidate.length !== stored.length || !timingSafeEqual(candidate, stored)) {
    return { ok: false, error: "Invalid email or password." };
  }

  return {
    ok: true,
    user: { id: Number(row.id), name: String(row.name), email: String(row.email) },
  };
}

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export async function createSession(userId: number): Promise<string> {
  const db = await getDb();
  const token = randomBytes(32).toString("hex");
  await db.execute({
    sql: "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
    args: [sha256(token), userId, Date.now() + SESSION_TTL_MS],
  });
  return token;
}

export async function getSessionUser(token: string): Promise<SessionUser | null> {
  if (!token) return null;
  const db = await getDb();
  const res = await db.execute({
    sql: `SELECT u.id, u.name, u.email, s.expires_at
          FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = ?`,
    args: [sha256(token)],
  });
  const row = res.rows[0];
  if (!row) return null;
  if (Number(row.expires_at) < Date.now()) {
    await db.execute({ sql: "DELETE FROM sessions WHERE token_hash = ?", args: [sha256(token)] });
    return null;
  }
  return { id: Number(row.id), name: String(row.name), email: String(row.email) };
}

export async function destroySession(token: string): Promise<void> {
  if (!token) return;
  const db = await getDb();
  await db.execute({ sql: "DELETE FROM sessions WHERE token_hash = ?", args: [sha256(token)] });
}

function defaultState(): PersistedState {
  return {
    mails: [],
    events: [],
    tasks: [],
    objectives: [],
    files: [],
    checkins: [],
    notifications: [],
    chat: [WELCOME_MESSAGE],
    drafts: [],
  };
}

export async function loadUserState(userId: number): Promise<PersistedState | null> {
  const db = await getDb();
  const res = await db.execute({
    sql: "SELECT slice, data FROM user_state WHERE user_id = ?",
    args: [userId],
  });
  if (res.rows.length === 0) return null;

  const loaded: Partial<PersistedState> = {};
  for (const row of res.rows) {
    const slice = String(row.slice);
    if ((PERSISTED_SLICES as string[]).includes(slice)) {
      (loaded as Record<string, unknown>)[slice] = JSON.parse(String(row.data));
    }
  }
  return { ...defaultState(), ...loaded };
}

export async function saveUserState(userId: number, state: PersistedState): Promise<void> {
  const db = await getDb();
  const now = Date.now();
  const statements: InStatement[] = [];
  for (const slice of PERSISTED_SLICES) {
    const value = (state as unknown as Record<string, unknown>)[slice];
    if (Array.isArray(value)) {
      statements.push({
        sql: `INSERT INTO user_state (user_id, slice, data, updated_at)
              VALUES (?, ?, ?, ?)
              ON CONFLICT(user_id, slice) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
        args: [userId, slice, JSON.stringify(value), now],
      });
    }
  }
  if (statements.length > 0) await db.batch(statements, "write"); // atomic
}

export async function getOrCreateUserState(userId: number): Promise<PersistedState> {
  const existing = await loadUserState(userId);
  if (existing) return existing;
  const seeded = defaultState();
  await saveUserState(userId, seeded);
  return seeded;
}

export interface GoogleTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number;
  scope: string;
}

/** Tokens are encrypted at rest (AES-256-GCM, see lib/crypto.ts). */
export async function saveGoogleTokens(userId: number, tokens: GoogleTokens): Promise<void> {
  const db = await getDb();
  await db.execute({
    sql: `INSERT INTO google_tokens (user_id, access_token, refresh_token, expires_at, scope)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET
            access_token = excluded.access_token,
            refresh_token = COALESCE(excluded.refresh_token, google_tokens.refresh_token),
            expires_at = excluded.expires_at,
            scope = excluded.scope`,
    args: [
      userId,
      encryptSecret(tokens.accessToken),
      encryptNullable(tokens.refreshToken),
      tokens.expiresAt,
      tokens.scope,
    ],
  });
}

export async function loadGoogleTokens(userId: number): Promise<GoogleTokens | null> {
  const db = await getDb();
  const res = await db.execute({
    sql: "SELECT access_token, refresh_token, expires_at, scope FROM google_tokens WHERE user_id = ?",
    args: [userId],
  });
  const row = res.rows[0];
  if (!row) return null;
  return {
    accessToken: decryptSecret(String(row.access_token)),
    refreshToken: decryptNullable(row.refresh_token === null ? null : String(row.refresh_token)),
    expiresAt: Number(row.expires_at),
    scope: String(row.scope),
  };
}

export async function hasGoogleTokens(userId: number): Promise<boolean> {
  const db = await getDb();
  const res = await db.execute({
    sql: "SELECT 1 FROM google_tokens WHERE user_id = ?",
    args: [userId],
  });
  return res.rows.length > 0;
}

export async function deleteGoogleTokens(userId: number): Promise<void> {
  const db = await getDb();
  await db.execute({ sql: "DELETE FROM google_tokens WHERE user_id = ?", args: [userId] });
}

/**
 * Delete every record belonging to a user, atomically.
 *
 * The users row is removed last; FK cascades are supplemented by explicit
 * deletes so the operation does not depend on the foreign_keys pragma being
 * enabled. Repeated calls for a missing user are a safe no-op.
 */
export async function deleteUserAccount(userId: number): Promise<boolean> {
  const db = await getDb();
  const exists = await db.execute({ sql: "SELECT id FROM users WHERE id = ?", args: [userId] });
  if (exists.rows.length === 0) return false;

  await db.batch(
    [
      { sql: "DELETE FROM sessions WHERE user_id = ?", args: [userId] },
      { sql: "DELETE FROM user_state WHERE user_id = ?", args: [userId] },
      { sql: "DELETE FROM google_tokens WHERE user_id = ?", args: [userId] },
      { sql: "DELETE FROM users WHERE id = ?", args: [userId] },
    ],
    "write",
  );
  return true;
}
