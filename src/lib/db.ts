import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import path from "node:path";
import { WELCOME_MESSAGE } from "./chief";
import { decryptNullable, decryptSecret, encryptNullable, encryptSecret } from "./crypto";
import { PERSISTED_SLICES, type PersistedState } from "./types";

/**
 * Database: PostgreSQL.
 * - Production / serverless: set DATABASE_URL to the Neon pooled connection string
 *   (the Vercel Neon integration sets it automatically).
 * - Local dev and tests: no setup needed. Falls back to an embedded Postgres
 *   (PGlite) stored in ATLAS_DB_PATH or ./.atlas-db. ATLAS_DB_PATH=memory:// keeps it in memory.
 * Same SQL, same schema in both.
 */
type Row = Record<string, unknown>;
type Statement = { sql: string; args?: unknown[] };

interface Db {
  query(sql: string, args?: unknown[]): Promise<Row[]>;
  /** Runs all statements in one transaction. */
  transaction(statements: Statement[]): Promise<void>;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower ON users (lower(email));
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
  CREATE TABLE IF NOT EXISTS user_state (
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    slice TEXT NOT NULL,
    data TEXT NOT NULL,
    updated_at BIGINT NOT NULL,
    PRIMARY KEY (user_id, slice)
  );
  CREATE TABLE IF NOT EXISTS google_tokens (
    user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    access_token TEXT NOT NULL,
    refresh_token TEXT,
    expires_at BIGINT NOT NULL,
    scope TEXT NOT NULL
  );
  ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at BIGINT;
  CREATE TABLE IF NOT EXISTS rate_limits (
    key TEXT PRIMARY KEY,
    count INTEGER NOT NULL,
    reset_at BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS rate_limits_reset ON rate_limits(reset_at);
  CREATE TABLE IF NOT EXISTS audit_log (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
    event TEXT NOT NULL,
    ip TEXT,
    user_agent TEXT,
    detail TEXT,
    created_at BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS audit_log_user_time ON audit_log(user_id, created_at DESC);
  CREATE TABLE IF NOT EXISTS auth_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose TEXT NOT NULL,
    expires_at BIGINT NOT NULL,
    used_at BIGINT,
    created_at BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS auth_tokens_user_purpose ON auth_tokens(user_id, purpose);
`;

/** Lets queries keep `?` placeholders; Postgres wants $1, $2, ... */
function toPg(sql: string): string {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

async function connectPostgres(url: string): Promise<Db> {
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: url, max: 5 });
  return {
    async query(sql, args = []) {
      const res = await pool.query(toPg(sql), args);
      return res.rows as Row[];
    },
    async transaction(statements) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        for (const st of statements) await client.query(toPg(st.sql), st.args ?? []);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
  };
}

async function connectEmbedded(): Promise<Db> {
  if (process.env.NODE_ENV === "production" && process.env.VERCEL) {
    throw new Error("DATABASE_URL is required in production (connect Neon in Vercel).");
  }
  const { PGlite } = await import("@electric-sql/pglite");
  const target = process.env.ATLAS_DB_PATH || path.join(process.cwd(), ".atlas-db");
  const pg = target === "memory://" ? new PGlite() : new PGlite(target);
  return {
    async query(sql, args = []) {
      const res = await pg.query<Row>(toPg(sql), args);
      return res.rows;
    },
    async transaction(statements) {
      await pg.transaction(async (tx) => {
        for (const st of statements) await tx.query(toPg(st.sql), st.args ?? []);
      });
    },
  };
}

declare global {
  var __atlasDb: Promise<Db> | undefined;
}

function getDb(): Promise<Db> {
  if (!globalThis.__atlasDb) {
    globalThis.__atlasDb = (async () => {
      const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
      const db = url ? await connectPostgres(url) : await connectEmbedded();
      for (const stmt of SCHEMA.split(";").map((x) => x.trim()).filter(Boolean)) {
        await db.query(stmt); // schema has no placeholders
      }
      return db;
    })();
    // Let a failed init be retried on the next call instead of caching the rejection.
    globalThis.__atlasDb.catch(() => {
      globalThis.__atlasDb = undefined;
    });
  }
  return globalThis.__atlasDb;
}

/**
 * Low-level query access for sibling modules (rate limits, audit log, auth
 * tokens). Uses `?` placeholders like everything else in this file.
 */
export async function dbQuery(sql: string, args: unknown[] = []): Promise<Row[]> {
  const db = await getDb();
  return db.query(sql, args);
}

export async function dbTransaction(statements: Statement[]): Promise<void> {
  const db = await getDb();
  await db.transaction(statements);
}

function hashPassword(password: string, salt: Buffer): string {
  return scryptSync(password, salt, 64).toString("hex");
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export interface SessionUser {
  id: number;
  name: string;
  email: string;
  emailVerified: boolean;
}

export async function createUser(
  name: string,
  email: string,
  password: string,
): Promise<{ ok: true; user: SessionUser } | { ok: false; error: string }> {
  const db = await getDb();
  const normalized = email.trim().toLowerCase();
  const existing = await db.query("SELECT id FROM users WHERE email = ?", [normalized]);
  if (existing.length > 0) {
    return { ok: false, error: "An account with that email already exists." };
  }

  const salt = randomBytes(16);
  try {
    const info = await db.query(
      "INSERT INTO users (name, email, password_hash, salt) VALUES (?, ?, ?, ?) RETURNING id",
      [name.trim(), normalized, hashPassword(password, salt), salt.toString("hex")],
    );
    return {
      ok: true,
      user: { id: Number(info[0].id), name: name.trim(), email: normalized, emailVerified: false },
    };
  } catch (error) {
    // Two concurrent signups can both pass the existence check; the unique
    // index catches the loser (Postgres 23505). Report a conflict, not a 500.
    if (isUniqueViolation(error)) {
      return { ok: false, error: "An account with that email already exists." };
    }
    throw error;
  }
}

function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (code === "23505") return true;
  const message = error instanceof Error ? error.message : "";
  return /duplicate key|unique constraint/i.test(message);
}

const DUMMY_SALT = Buffer.alloc(16, 7);

export async function verifyCredentials(
  email: string,
  password: string,
): Promise<{ ok: true; user: SessionUser } | { ok: false; error: string }> {
  const db = await getDb();
  const res = await db.query("SELECT id, name, email, password_hash, salt, email_verified_at FROM users WHERE email = ?", [email.trim().toLowerCase()]);
  const row = res[0];
  if (!row) {
    // Equalize timing with the real path so an unknown email is not
    // distinguishable from a wrong password by response time.
    hashPassword(password, DUMMY_SALT);
    return { ok: false, error: "Invalid email or password." };
  }

  const salt = Buffer.from(String(row.salt), "hex");
  const candidate = Buffer.from(hashPassword(password, salt), "hex");
  const stored = Buffer.from(String(row.password_hash), "hex");

  if (candidate.length !== stored.length || !timingSafeEqual(candidate, stored)) {
    return { ok: false, error: "Invalid email or password." };
  }

  return {
    ok: true,
    user: {
      id: Number(row.id),
      name: String(row.name),
      email: String(row.email),
      emailVerified: row.email_verified_at !== null && row.email_verified_at !== undefined,
    },
  };
}

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export async function createSession(userId: number): Promise<string> {
  const db = await getDb();
  const token = randomBytes(32).toString("hex");
  await db.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)", [sha256(token), userId, Date.now() + SESSION_TTL_MS]);
  return token;
}

export async function getSessionUser(token: string): Promise<SessionUser | null> {
  if (!token) return null;
  const db = await getDb();
  const res = await db.query(`SELECT u.id, u.name, u.email, u.email_verified_at, s.expires_at
          FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = ?`, [sha256(token)]);
  const row = res[0];
  if (!row) return null;
  if (Number(row.expires_at) < Date.now()) {
    await db.query("DELETE FROM sessions WHERE token_hash = ?", [sha256(token)]);
    return null;
  }
  return {
    id: Number(row.id),
    name: String(row.name),
    email: String(row.email),
    emailVerified: row.email_verified_at !== null && row.email_verified_at !== undefined,
  };
}

export async function destroySession(token: string): Promise<void> {
  if (!token) return;
  const db = await getDb();
  await db.query("DELETE FROM sessions WHERE token_hash = ?", [sha256(token)]);
}

/** Revokes every session for a user, optionally keeping the caller's own. */
export async function deleteUserSessions(userId: number, keepToken?: string): Promise<void> {
  const db = await getDb();
  if (keepToken) {
    await db.query("DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?", [
      userId,
      sha256(keepToken),
    ]);
  } else {
    await db.query("DELETE FROM sessions WHERE user_id = ?", [userId]);
  }
}

export async function findUserByEmail(email: string): Promise<SessionUser | null> {
  const db = await getDb();
  const res = await db.query("SELECT id, name, email, email_verified_at FROM users WHERE email = ?", [
    email.trim().toLowerCase(),
  ]);
  const row = res[0];
  if (!row) return null;
  return {
    id: Number(row.id),
    name: String(row.name),
    email: String(row.email),
    emailVerified: row.email_verified_at !== null && row.email_verified_at !== undefined,
  };
}

export async function findUserById(userId: number): Promise<SessionUser | null> {
  const db = await getDb();
  const res = await db.query("SELECT id, name, email, email_verified_at FROM users WHERE id = ?", [userId]);
  const row = res[0];
  if (!row) return null;
  return {
    id: Number(row.id),
    name: String(row.name),
    email: String(row.email),
    emailVerified: row.email_verified_at !== null && row.email_verified_at !== undefined,
  };
}

/** Replaces the password hash with a fresh salt. Callers decide which sessions survive. */
export async function setUserPassword(userId: number, password: string): Promise<void> {
  const db = await getDb();
  const salt = randomBytes(16);
  await db.query("UPDATE users SET password_hash = ?, salt = ? WHERE id = ?", [
    hashPassword(password, salt),
    salt.toString("hex"),
    userId,
  ]);
}

export async function markEmailVerified(userId: number): Promise<void> {
  const db = await getDb();
  await db.query("UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?", [
    Date.now(),
    userId,
  ]);
}

export async function updateUserName(userId: number, name: string): Promise<void> {
  const db = await getDb();
  await db.query("UPDATE users SET name = ? WHERE id = ?", [name.trim(), userId]);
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
  const res = await db.query("SELECT slice, data FROM user_state WHERE user_id = ?", [userId]);
  if (res.length === 0) return null;

  const loaded: Partial<PersistedState> = {};
  for (const row of res) {
    const slice = String(row.slice);
    if (!(PERSISTED_SLICES as string[]).includes(slice)) continue;
    try {
      const value = JSON.parse(String(row.data));
      if (Array.isArray(value)) (loaded as Record<string, unknown>)[slice] = value;
    } catch {
      // A corrupt slice must not take the whole dashboard down; fall back to
      // the default for that slice and keep the rest.
    }
  }
  return { ...defaultState(), ...loaded };
}

/**
 * Writes only the slices present in `state`, so a partial update never
 * reverts slices written concurrently by another request.
 */
export async function saveUserState(
  userId: number,
  state: Partial<PersistedState>,
): Promise<void> {
  const db = await getDb();
  const now = Date.now();
  const statements: Statement[] = [];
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
  if (statements.length > 0) await db.transaction(statements); // atomic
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
  await db.query(`INSERT INTO google_tokens (user_id, access_token, refresh_token, expires_at, scope)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET
            access_token = excluded.access_token,
            refresh_token = COALESCE(excluded.refresh_token, google_tokens.refresh_token),
            expires_at = excluded.expires_at,
            scope = excluded.scope`, [
      userId,
      encryptSecret(tokens.accessToken),
      encryptNullable(tokens.refreshToken),
      tokens.expiresAt,
      tokens.scope,
    ]);
}

export async function loadGoogleTokens(userId: number): Promise<GoogleTokens | null> {
  const db = await getDb();
  const res = await db.query("SELECT access_token, refresh_token, expires_at, scope FROM google_tokens WHERE user_id = ?", [userId]);
  const row = res[0];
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
  const res = await db.query("SELECT 1 FROM google_tokens WHERE user_id = ?", [userId]);
  return res.length > 0;
}

export async function deleteGoogleTokens(userId: number): Promise<void> {
  const db = await getDb();
  await db.query("DELETE FROM google_tokens WHERE user_id = ?", [userId]);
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
  const exists = await db.query("SELECT id FROM users WHERE id = ?", [userId]);
  if (exists.length === 0) return false;

  await db.transaction(
    [
      { sql: "DELETE FROM sessions WHERE user_id = ?", args: [userId] },
      { sql: "DELETE FROM user_state WHERE user_id = ?", args: [userId] },
      { sql: "DELETE FROM google_tokens WHERE user_id = ?", args: [userId] },
      { sql: "DELETE FROM auth_tokens WHERE user_id = ?", args: [userId] },
      { sql: "DELETE FROM audit_log WHERE user_id = ?", args: [userId] },
      { sql: "DELETE FROM users WHERE id = ?", args: [userId] },
    ],
  );
  return true;
}

/** Internal: raw read used by tests to inspect stored rows. Not for app code. */
export async function rawQueryForTests(sql: string, args: unknown[] = []): Promise<Row[]> {
  const db = await getDb();
  return db.query(sql, args);
}
