import { NextResponse } from "next/server";
import { readJsonBody } from "@/lib/http";
import { clientIp, consume } from "@/lib/rateLimit";
import { auditContext } from "@/lib/audit";
import { verifyEmailWithToken } from "@/lib/accountSecurity";

const MAX_BODY_BYTES = 4 * 1024;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_IP = 30;

/**
 * POST /api/auth/verify-email { token }
 * A POST (not a GET on the link itself) so link scanners in mail clients do
 * not spend the token before the person opens it.
 */
export async function POST(request: Request) {
  const ip = clientIp(request);
  const limit = await consume(`verify:ip:${ip}`, MAX_PER_IP, WINDOW_MS);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Too many attempts. Please wait a while and try again." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } },
    );
  }
  const parsed = await readJsonBody<{ token?: string }>(request, MAX_BODY_BYTES);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const result = await verifyEmailWithToken(parsed.data?.token ?? "", auditContext(request, ip));
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
  return NextResponse.json({ ok: true });
}
