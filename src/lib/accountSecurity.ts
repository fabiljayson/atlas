import { randomBytes } from "node:crypto";
import {
  dbQuery,
  deleteUserSessions,
  findUserByEmail,
  findUserById,
  markEmailVerified,
  setUserPassword,
  sha256,
  verifyCredentials,
  type SessionUser,
} from "./db";
import { recordAudit, type AuditContext } from "./audit";
import { sendMail } from "./mail";

/**
 * Password reset, email verification and password change.
 *
 * Tokens: 32 random bytes, sent to the user once, stored only as a SHA-256
 * hash. Each is single-use (consumed by one atomic UPDATE), expires, and is
 * scoped to one purpose. Issuing a new token for a purpose retires the older
 * unused ones for that user.
 */

export type TokenPurpose = "password_reset" | "email_verify";

export const RESET_TTL_MS = 30 * 60 * 1000;
export const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 200;

export function passwordProblem(password: string): string | null {
  if (password.length < PASSWORD_MIN) return `Password must be at least ${PASSWORD_MIN} characters.`;
  if (password.length > PASSWORD_MAX) return `Password must be at most ${PASSWORD_MAX} characters.`;
  return null;
}

/**
 * Base URL for links in emails. Never derived from the request Host header in
 * production, since a forged Host would put an attacker's domain in a reset link.
 */
export function appBaseUrl(request?: Request, env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.APP_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  const vercelProd = env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (vercelProd) return `https://${vercelProd.replace(/\/+$/, "")}`;
  if (env.NODE_ENV !== "production" && request) return new URL(request.url).origin;
  if (env.NODE_ENV !== "production") return "http://localhost:3000";
  throw new Error("APP_URL is required in production to build email links.");
}

export async function issueToken(
  userId: number,
  purpose: TokenPurpose,
  ttlMs: number,
): Promise<string> {
  const now = Date.now();
  const token = randomBytes(32).toString("base64url");
  await dbQuery(
    "UPDATE auth_tokens SET used_at = ? WHERE user_id = ? AND purpose = ? AND used_at IS NULL",
    [now, userId, purpose],
  );
  await dbQuery(
    `INSERT INTO auth_tokens (token_hash, user_id, purpose, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    [sha256(token), userId, purpose, now + ttlMs, now],
  );
  // Drop rows that can never be used again.
  await dbQuery("DELETE FROM auth_tokens WHERE expires_at < ?", [now - 7 * 24 * 60 * 60 * 1000]).catch(
    () => {},
  );
  return token;
}

/** Atomically marks a live token used and returns its user, or null. */
export async function consumeToken(token: string, purpose: TokenPurpose): Promise<number | null> {
  if (!token || token.length > 200) return null;
  const now = Date.now();
  const rows = await dbQuery(
    `UPDATE auth_tokens SET used_at = ?
     WHERE token_hash = ? AND purpose = ? AND used_at IS NULL AND expires_at > ?
     RETURNING user_id`,
    [now, sha256(token), purpose, now],
  );
  return rows[0] ? Number(rows[0].user_id) : null;
}

function resetEmail(name: string, link: string) {
  return {
    subject: "Reset your Atlas password",
    text: [
      `Hello ${name},`,
      "",
      "Someone asked to reset the password for your Atlas account. If it was you, open this link within 30 minutes:",
      "",
      link,
      "",
      "If you did not ask for this, you can ignore this email. Your password stays the same.",
    ].join("\n"),
  };
}

function verifyEmail(name: string, link: string) {
  return {
    subject: "Confirm your email for Atlas",
    text: [
      `Hello ${name},`,
      "",
      "Please confirm this email address for your Atlas account. The link works for 24 hours:",
      "",
      link,
      "",
      "If you did not create an Atlas account, you can ignore this email.",
    ].join("\n"),
  };
}

/**
 * Starts a password reset. Behaves the same whether or not the account
 * exists, so the caller can always answer with the same generic message.
 */
export async function requestPasswordReset(
  email: string,
  baseUrl: string,
  ctx: AuditContext,
): Promise<void> {
  const user = await findUserByEmail(email);
  if (!user) return;
  const token = await issueToken(user.id, "password_reset", RESET_TTL_MS);
  const link = `${baseUrl}/reset-password?token=${encodeURIComponent(token)}`;
  await recordAudit(user.id, "password_reset_requested", ctx);
  await sendMail({ to: user.email, ...resetEmail(user.name, link) });
}

export async function resetPasswordWithToken(
  token: string,
  newPassword: string,
  ctx: AuditContext,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const problem = passwordProblem(newPassword);
  if (problem) return { ok: false, error: problem };
  const userId = await consumeToken(token, "password_reset");
  if (!userId) return { ok: false, error: "This link is invalid or has expired. Request a new one." };
  await setUserPassword(userId, newPassword);
  await deleteUserSessions(userId); // sign out everywhere
  // Following the emailed link proves control of the address.
  await markEmailVerified(userId);
  await recordAudit(userId, "password_reset", ctx);
  return { ok: true };
}

export async function sendVerificationEmail(
  user: SessionUser,
  baseUrl: string,
  ctx: AuditContext,
): Promise<void> {
  if (user.emailVerified) return;
  const token = await issueToken(user.id, "email_verify", VERIFY_TTL_MS);
  const link = `${baseUrl}/verify-email?token=${encodeURIComponent(token)}`;
  await sendMail({ to: user.email, ...verifyEmail(user.name, link) });
  await recordAudit(user.id, "email_verification_sent", ctx);
}

export async function verifyEmailWithToken(
  token: string,
  ctx: AuditContext,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const userId = await consumeToken(token, "email_verify");
  if (!userId) return { ok: false, error: "This link is invalid or has expired. Request a new one from Settings." };
  await markEmailVerified(userId);
  await recordAudit(userId, "email_verified", ctx);
  return { ok: true };
}

export async function changePassword(
  userId: number,
  currentPassword: string,
  newPassword: string,
  keepSessionToken: string,
  ctx: AuditContext,
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const user = await findUserById(userId);
  if (!user) return { ok: false, status: 401, error: "Unauthorized" };
  const problem = passwordProblem(newPassword);
  if (problem) return { ok: false, status: 400, error: problem };
  const check = await verifyCredentials(user.email, currentPassword);
  if (!check.ok) return { ok: false, status: 403, error: "Your current password is not correct." };
  await setUserPassword(userId, newPassword);
  await deleteUserSessions(userId, keepSessionToken); // other devices are signed out
  await recordAudit(userId, "password_change", ctx);
  return { ok: true };
}
