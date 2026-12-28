import { NextResponse } from "next/server";
import { readJsonBody } from "@/lib/http";
import { clientIp, isBlocked, registerFailure } from "@/lib/rateLimit";
import { auditContext } from "@/lib/audit";
import { changePassword } from "@/lib/accountSecurity";
import { currentSession } from "@/lib/session";

const MAX_BODY_BYTES = 4 * 1024;
const FAIL_WINDOW_MS = 15 * 60 * 1000;

/** POST /api/account/password { currentPassword, newPassword }. Signs out other devices. */
export async function POST(request: Request) {
  const session = await currentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const key = `password-change:user:${session.user.id}`;
  const block = await isBlocked(key, 5);
  if (block.blocked) {
    return NextResponse.json(
      { error: "Too many attempts. Please wait a while and try again." },
      { status: 429, headers: { "Retry-After": String(block.retryAfterSec) } },
    );
  }

  const parsed = await readJsonBody<{ currentPassword?: string; newPassword?: string }>(
    request,
    MAX_BODY_BYTES,
  );
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });

  const result = await changePassword(
    session.user.id,
    parsed.data?.currentPassword ?? "",
    parsed.data?.newPassword ?? "",
    session.token,
    auditContext(request, clientIp(request)),
  );
  if (!result.ok) {
    if (result.status === 403) await registerFailure(key, FAIL_WINDOW_MS);
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json({ ok: true });
}
