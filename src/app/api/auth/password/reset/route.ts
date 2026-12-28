import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { readJsonBody } from "@/lib/http";
import { clientIp, consume } from "@/lib/rateLimit";
import { auditContext } from "@/lib/audit";
import { resetPasswordWithToken } from "@/lib/accountSecurity";
import { SESSION_COOKIE } from "@/lib/session";

const MAX_BODY_BYTES = 4 * 1024;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_IP = 20;

/** POST /api/auth/password/reset { token, password } */
export async function POST(request: Request) {
  const ip = clientIp(request);
  const limit = await consume(`reset:ip:${ip}`, MAX_PER_IP, WINDOW_MS);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Too many attempts. Please wait a while and try again." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } },
    );
  }

  const parsed = await readJsonBody<{ token?: string; password?: string }>(request, MAX_BODY_BYTES);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const token = parsed.data?.token ?? "";
  const password = parsed.data?.password ?? "";
  if (!token) {
    return NextResponse.json({ error: "This link is invalid or has expired. Request a new one." }, { status: 400 });
  }

  const result = await resetPasswordWithToken(token, password, auditContext(request, ip));
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });

  // Every session was revoked, including any on this device.
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE);
  return NextResponse.json({ ok: true });
}
