import { dbQuery, sha256 } from "./db";

/**
 * Security audit log. One row per security-relevant event, readable by the
 * account owner in Settings. Writes never throw: a failed audit insert is
 * logged to the server console and the request carries on.
 *
 * Never put secrets (passwords, tokens, codes) in `detail`.
 */
export type AuditEvent =
  | "signup"
  | "login_success"
  | "login_failure"
  | "logout"
  | "password_change"
  | "password_reset_requested"
  | "password_reset"
  | "email_verification_sent"
  | "email_verified"
  | "google_connect"
  | "google_disconnect"
  | "google_token_refresh_failed"
  | "settings_change";

export interface AuditEntry {
  id: number;
  event: AuditEvent;
  ip: string | null;
  userAgent: string | null;
  detail: Record<string, unknown> | null;
  createdAt: number;
}

export interface AuditContext {
  ip?: string | null;
  userAgent?: string | null;
}

const MAX_UA = 300;

export function auditContext(request: Request, ip: string): AuditContext {
  return { ip, userAgent: request.headers.get("user-agent")?.slice(0, MAX_UA) ?? null };
}

/** Hash an email for failure rows that have no user, so the log holds no raw address. */
export function emailFingerprint(email: string): string {
  return sha256(`atlas-audit:${email.trim().toLowerCase()}`).slice(0, 16);
}

export async function recordAudit(
  userId: number | null,
  event: AuditEvent,
  ctx: AuditContext = {},
  detail?: Record<string, unknown>,
): Promise<void> {
  try {
    await dbQuery(
      `INSERT INTO audit_log (user_id, event, ip, user_agent, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        userId,
        event,
        ctx.ip ?? null,
        ctx.userAgent ?? null,
        detail ? JSON.stringify(detail) : null,
        Date.now(),
      ],
    );
  } catch (error) {
    console.error("[atlas] audit write failed", event, error instanceof Error ? error.message : error);
  }
}

export async function listAuditForUser(userId: number, limit = 50): Promise<AuditEntry[]> {
  const capped = Math.max(1, Math.min(200, Math.floor(limit)));
  const rows = await dbQuery(
    `SELECT id, event, ip, user_agent, detail, created_at FROM audit_log
     WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
    [userId, capped],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    event: String(row.event) as AuditEvent,
    ip: row.ip === null ? null : String(row.ip),
    userAgent: row.user_agent === null ? null : String(row.user_agent),
    detail: row.detail === null ? null : (JSON.parse(String(row.detail)) as Record<string, unknown>),
    createdAt: Number(row.created_at),
  }));
}
