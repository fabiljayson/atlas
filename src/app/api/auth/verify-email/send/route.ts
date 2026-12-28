import { NextResponse } from "next/server";
import { clientIp, consume } from "@/lib/rateLimit";
import { auditContext } from "@/lib/audit";
import { appBaseUrl, sendVerificationEmail } from "@/lib/accountSecurity";
import { MailNotConfiguredError } from "@/lib/mail";
import { currentSession } from "@/lib/session";

const WINDOW_MS = 60 * 60 * 1000;
const MAX_PER_USER = 3;

/** POST /api/auth/verify-email/send: resend the verification link to the signed-in user. */
export async function POST(request: Request) {
  const session = await currentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { user } = session;
  if (user.emailVerified) return NextResponse.json({ ok: true, alreadyVerified: true });

  const limit = await consume(`verify-send:user:${user.id}`, MAX_PER_USER, WINDOW_MS);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "A link was sent recently. Please check your inbox or try again later." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } },
    );
  }

  try {
    await sendVerificationEmail(user, appBaseUrl(request), auditContext(request, clientIp(request)));
  } catch (error) {
    if (error instanceof MailNotConfiguredError) {
      return NextResponse.json(
        { error: "Email is not available right now. Please try again later." },
        { status: 503 },
      );
    }
    console.error("[atlas] verification email failed", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "The email could not be sent. Please try again later." }, { status: 502 });
  }
  return NextResponse.json({ ok: true });
}
