import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { verifyCredentials, createSession } from "@/lib/db";
import { clearFailures, clientIp, isBlocked, registerFailure } from "@/lib/rateLimit";
import { readJsonBody } from "@/lib/http";
import { auditContext, emailFingerprint, recordAudit } from "@/lib/audit";
import { findUserByEmail } from "@/lib/db";

const FAIL_WINDOW_MS = 15 * 60 * 1000;
const MAX_BODY_BYTES = 16 * 1024;

export async function POST(request: Request) {
  const parsed = await readJsonBody<{ email?: string; password?: string }>(
    request,
    MAX_BODY_BYTES,
  );
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  }
  const body = parsed.data;

  const email = body?.email?.trim() ?? "";
  const password = body?.password ?? "";

  if (!email || !password) {
    return NextResponse.json({ error: "Email and password are required." }, { status: 400 });
  }

  const ip = clientIp(request);
  const emailKey = `login:email:${email.toLowerCase()}`;
  const ipKey = `login:ip:${ip}`;

  const emailBlock = await isBlocked(emailKey, 5);
  const ipBlock = await isBlocked(ipKey, 20);
  const block = emailBlock.blocked ? emailBlock : ipBlock;
  if (block.blocked) {
    const known = await findUserByEmail(email);
    await recordAudit(known?.id ?? null, "login_failure", auditContext(request, ip), {
      reason: "rate_limited",
      ...(known ? {} : { email: emailFingerprint(email) }),
    });
    return NextResponse.json(
      {
        error: `Too many attempts. Try again in ${Math.max(1, Math.ceil(block.retryAfterSec / 60))} minute(s).`,
      },
      { status: 429, headers: { "Retry-After": String(block.retryAfterSec) } },
    );
  }

  const result = await verifyCredentials(email, password);
  if (!result.ok) {
    await registerFailure(emailKey, FAIL_WINDOW_MS);
    await registerFailure(ipKey, FAIL_WINDOW_MS);
    const known = await findUserByEmail(email);
    await recordAudit(known?.id ?? null, "login_failure", auditContext(request, ip), {
      reason: "bad_credentials",
      ...(known ? {} : { email: emailFingerprint(email) }),
    });
    return NextResponse.json({ error: result.error }, { status: 401 });
  }

  await clearFailures(emailKey);
  await recordAudit(result.user.id, "login_success", auditContext(request, ip));

  const token = await createSession(result.user.id);
  const cookieStore = await cookies();
  cookieStore.set("atlas_session", token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 30 * 24 * 60 * 60,
  });

  return NextResponse.json({ user: result.user });
}
