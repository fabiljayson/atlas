import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { destroySession, getSessionUser } from "@/lib/db";
import { auditContext, recordAudit } from "@/lib/audit";
import { clientIp } from "@/lib/rateLimit";

export async function POST(request: Request) {
  const cookieStore = await cookies();
  const token = cookieStore.get("atlas_session")?.value;
  if (token) {
    const user = await getSessionUser(token);
    await destroySession(token);
    if (user) await recordAudit(user.id, "logout", auditContext(request, clientIp(request)));
  }
  cookieStore.delete("atlas_session");
  return NextResponse.json({ ok: true });
}
