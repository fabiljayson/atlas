import { NextResponse } from "next/server";
import { updateUserName } from "@/lib/db";
import { readJsonBody } from "@/lib/http";
import { clientIp } from "@/lib/rateLimit";
import { auditContext, recordAudit } from "@/lib/audit";
import { currentSession } from "@/lib/session";

const MAX_BODY_BYTES = 4 * 1024;

/** PATCH /api/account/profile { name } */
export async function PATCH(request: Request) {
  const session = await currentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = await readJsonBody<{ name?: string }>(request, MAX_BODY_BYTES);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const name = parsed.data?.name?.trim() ?? "";
  if (name.length < 2 || name.length > 100) {
    return NextResponse.json({ error: "Please enter a name between 2 and 100 characters." }, { status: 400 });
  }
  if (name !== session.user.name) {
    await updateUserName(session.user.id, name);
    await recordAudit(session.user.id, "settings_change", auditContext(request, clientIp(request)), {
      field: "name",
    });
  }
  return NextResponse.json({ ok: true, name });
}
