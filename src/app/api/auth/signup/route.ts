import { after, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createUser, createSession } from "@/lib/db";
import { clientIp, isBlocked, registerFailure } from "@/lib/rateLimit";
import { readJsonBody } from "@/lib/http";
import { auditContext, recordAudit } from "@/lib/audit";
import { appBaseUrl, passwordProblem, sendVerificationEmail } from "@/lib/accountSecurity";

const SIGNUP_WINDOW_MS = 60 * 60 * 1000;
const MAX_SIGNUPS_PER_IP = 10;
const MAX_BODY_BYTES = 16 * 1024;

export async function POST(request: Request) {
  const parsed = await readJsonBody<{ name?: string; email?: string; password?: string }>(
    request,
    MAX_BODY_BYTES,
  );
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  }
  const body = parsed.data;

  const name = body?.name?.trim() ?? "";
  const email = body?.email?.trim() ?? "";
  const password = body?.password ?? "";

  const ip = clientIp(request);
  const ipKey = `signup:ip:${ip}`;
  const limit = await isBlocked(ipKey, MAX_SIGNUPS_PER_IP);
  if (limit.blocked) {
    return NextResponse.json(
      { error: "Too many signups from this network. Try again later." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } },
    );
  }
  await registerFailure(ipKey, SIGNUP_WINDOW_MS);

  if (name.length < 2) {
    return NextResponse.json({ error: "Please enter your name." }, { status: 400 });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ error: "Please enter a valid email." }, { status: 400 });
  }
  const problem = passwordProblem(password);
  if (problem) {
    return NextResponse.json({ error: problem }, { status: 400 });
  }

  const result = await createUser(name, email, password);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 409 });
  }

  const ctx = auditContext(request, ip);
  await recordAudit(result.user.id, "signup", ctx);
  // Send the verification email after the response so signup stays fast.
  const baseUrl = appBaseUrl(request);
  const newUser = result.user;
  after(async () => {
    try {
      await sendVerificationEmail(newUser, baseUrl, ctx);
    } catch (error) {
      console.error("[atlas] verification email failed", error instanceof Error ? error.message : error);
    }
  });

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
