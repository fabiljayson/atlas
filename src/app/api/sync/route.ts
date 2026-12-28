import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { deleteGoogleTokens, getSessionUser, loadGoogleTokens } from "@/lib/db";
import { syncGoogleIntoState } from "@/lib/google";
import { clientIp, consume } from "@/lib/rateLimit";
import { auditContext, recordAudit } from "@/lib/audit";

const SYNC_WINDOW_MS = 5 * 60 * 1000;
const MAX_SYNCS_PER_USER = 10;
const NO_STORE = { "Cache-Control": "no-store" };

/**
 * POST /api/sync — pull Gmail, Calendar, Tasks and Drive into the user's state.
 *
 * This is a POST because it mutates stored state and spends Google quota; a GET
 * can be prefetched or retried by intermediaries. It is also throttled per
 * account, since each call fans out to roughly a dozen Google requests.
 */
export async function POST(request: Request) {
  const cookieStore = await cookies();
  const token = cookieStore.get("atlas_session")?.value ?? "";
  const user = await getSessionUser(token);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const limit = await consume(`sync:user:${user.id}`, MAX_SYNCS_PER_USER, SYNC_WINDOW_MS);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Sync is cooling down. Try again in a moment." },
      {
        status: 429,
        headers: { ...NO_STORE, "Retry-After": String(limit.retryAfterSec) },
      },
    );
  }

  if (!(await loadGoogleTokens(user.id))) {
    return NextResponse.json({ connected: false, mails: [], events: [] }, { headers: NO_STORE });
  }

  try {
    const outcome = await syncGoogleIntoState(user.id);
    if (!outcome.connected) {
      return NextResponse.json({ connected: false, mails: [], events: [] }, { headers: NO_STORE });
    }
    if (outcome.updated.length === 0) {
      return NextResponse.json(
        { connected: true, error: "Sync failed. Try again shortly." },
        { status: 502, headers: NO_STORE },
      );
    }
    const payload: Record<string, unknown> = { connected: true, updated: outcome.updated };
    if (outcome.updated.includes("mails")) payload.mails = outcome.state.mails;
    if (outcome.updated.includes("events")) payload.events = outcome.state.events;
    if (outcome.updated.includes("tasks")) payload.tasks = outcome.state.tasks;
    if (outcome.updated.includes("files")) payload.files = outcome.state.files;
    return NextResponse.json(payload, { headers: NO_STORE });
  } catch (error) {
    // A 401 means the grant was revoked: drop tokens and report disconnected.
    if (error instanceof Error && /401/.test(error.message)) {
      await deleteGoogleTokens(user.id);
      await recordAudit(user.id, "google_token_refresh_failed", auditContext(request, clientIp(request)), {
        reason: "revoked",
      });
      return NextResponse.json({ connected: false, mails: [], events: [] }, { headers: NO_STORE });
    }
    return NextResponse.json(
      { connected: true, error: "Sync failed. Try again shortly." },
      { status: 502, headers: NO_STORE },
    );
  }
}
