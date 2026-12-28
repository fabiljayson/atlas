import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { deleteGoogleTokens, getSessionUser } from "@/lib/db";
import { auditContext, recordAudit } from "@/lib/audit";
import { clientIp } from "@/lib/rateLimit";

export async function DELETE(request: Request) {
  const cookieStore = await cookies();
  const token = cookieStore.get("atlas_session")?.value ?? "";
  const user = await getSessionUser(token);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  await deleteGoogleTokens(user.id);
  await recordAudit(user.id, "google_disconnect", auditContext(request, clientIp(request)));
  return NextResponse.json({ connected: false });
}
