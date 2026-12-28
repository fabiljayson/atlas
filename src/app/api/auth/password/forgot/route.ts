import { after, NextResponse } from "next/server";
import { readJsonBody } from "@/lib/http";
import { clientIp, consume } from "@/lib/rateLimit";
import { auditContext } from "@/lib/audit";
import { appBaseUrl, requestPasswordReset } from "@/lib/accountSecurity";
import { mailConfigured } from "@/lib/mail";

const MAX_BODY_BYTES = 4 * 1024;
const WINDOW_MS = 60 * 60 * 1000;
const MAX_PER_IP = 10;
const MAX_PER_EMAIL = 3;

const GENERIC_FORGOT_MESSAGE =
  "If an account exists for that email, a reset link is on its way. It works for 30 minutes.";

/**
 * POST /api/auth/password/forgot
 *
 * Always answers with the same message whether or not the account exists.
 * The lookup and the email happen after the response, so timing does not
 * reveal anything either.
 */
export async function POST(request: Request) {
  const parsed = await readJsonBody<{ email?: string }>(request, MAX_BODY_BYTES);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const email = parsed.data?.email?.trim().toLowerCase() ?? "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) {
    return NextResponse.json({ error: "Please enter a valid email." }, { status: 400 });
  }

  // Fail closed: never claim an email was sent when no provider is set up.
  if (!mailConfigured()) {
    return NextResponse.json(
      { error: "Password reset is not available right now. Please try again later." },
      { status: 503 },
    );
  }

  const ip = clientIp(request);
  const ipLimit = await consume(`forgot:ip:${ip}`, MAX_PER_IP, WINDOW_MS);
  if (!ipLimit.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please wait a while and try again." },
      { status: 429, headers: { "Retry-After": String(ipLimit.retryAfterSec) } },
    );
  }
  // Per-email limit is applied silently: the answer stays the same, no email is sent.
  const emailLimit = await consume(`forgot:email:${email}`, MAX_PER_EMAIL, WINDOW_MS);

  if (emailLimit.allowed) {
    const baseUrl = appBaseUrl(request);
    const ctx = auditContext(request, ip);
    after(async () => {
      try {
        await requestPasswordReset(email, baseUrl, ctx);
      } catch (error) {
        console.error("[atlas] password reset email failed", error instanceof Error ? error.message : error);
      }
    });
  }

  return NextResponse.json({ ok: true, message: GENERIC_FORGOT_MESSAGE });
}
