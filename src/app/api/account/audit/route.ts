import { NextResponse } from "next/server";
import { listAuditForUser } from "@/lib/audit";
import { currentSession } from "@/lib/session";

/** GET /api/account/audit?limit=50: the signed-in user's own security events, newest first. */
export async function GET(request: Request) {
  const session = await currentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const limit = Number(new URL(request.url).searchParams.get("limit") ?? "50");
  const entries = await listAuditForUser(session.user.id, Number.isFinite(limit) ? limit : 50);
  return NextResponse.json({ entries }, { headers: { "Cache-Control": "no-store" } });
}
