import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getSessionUser } from "@/lib/db";
import { respondToChief } from "@/lib/askChief";
import type { ChiefContext } from "@/lib/chief";
import { readJsonBody } from "@/lib/http";
import { clientIp, consume } from "@/lib/rateLimit";

const MAX_MESSAGE = 2000;
const MAX_BODY_BYTES = 256 * 1024;
const CHIEF_WINDOW_MS = 5 * 60 * 1000;
const MAX_CHIEF_PER_USER = 20;
const MAX_CHIEF_PER_IP = 60;

function isTaskArray(value: unknown): boolean {
  return Array.isArray(value) && value.length <= 200;
}

export async function POST(request: Request) {
  const cookieStore = await cookies();
  const token = cookieStore.get("atlas_session")?.value ?? "";
  const user = await getSessionUser(token);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Every call can spend provider tokens, so cap usage per account and per IP.
  const userLimit = await consume(`chief:user:${user.id}`, MAX_CHIEF_PER_USER, CHIEF_WINDOW_MS);
  const ipLimit = await consume(`chief:ip:${clientIp(request)}`, MAX_CHIEF_PER_IP, CHIEF_WINDOW_MS);
  const limit = !userLimit.allowed ? userLimit : ipLimit;
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Too many messages. Wait a moment and try again." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } },
    );
  }

  const parsed = await readJsonBody<{
    message?: string;
    ctx?: { tasks?: unknown; objectives?: unknown; files?: unknown; checkins?: unknown };
  }>(request, MAX_BODY_BYTES);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  }
  const body = parsed.data;

  const message = body?.message?.trim() ?? "";
  if (!message || message.length > MAX_MESSAGE) {
    return NextResponse.json(
      { error: `Message must be 1-${MAX_MESSAGE} characters.` },
      { status: 400 },
    );
  }

  const ctxIn = body?.ctx;
  const ctx: ChiefContext = {
    tasks: isTaskArray(ctxIn?.tasks) ? (ctxIn!.tasks as ChiefContext["tasks"]) : [],
    objectives: isTaskArray(ctxIn?.objectives)
      ? (ctxIn!.objectives as ChiefContext["objectives"])
      : [],
    files: isTaskArray(ctxIn?.files) ? (ctxIn!.files as ChiefContext["files"]) : [],
    checkins: isTaskArray(ctxIn?.checkins) ? (ctxIn!.checkins as ChiefContext["checkins"]) : [],
  };

  const reply = await respondToChief(message, ctx);
  return NextResponse.json(reply, { headers: { "Cache-Control": "no-store" } });
}
