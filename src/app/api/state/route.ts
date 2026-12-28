import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getSessionUser, getOrCreateUserState, saveUserState } from "@/lib/db";
import { PERSISTED_SLICES, type PersistedState } from "@/lib/types";
import { readJsonBody } from "@/lib/http";

const MAX_BODY_BYTES = 2_000_000;
const NO_STORE = { "Cache-Control": "no-store" };

async function requireUser() {
  const cookieStore = await cookies();
  const token = cookieStore.get("atlas_session")?.value ?? "";
  const user = await getSessionUser(token);
  if (!user) return null;
  return user;
}

export async function GET() {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ state: await getOrCreateUserState(user.id) }, { headers: NO_STORE });
}

export async function PUT(request: Request) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = await readJsonBody<{ state?: unknown }>(request, MAX_BODY_BYTES);
  if (!parsed.ok) {
    return NextResponse.json(
      { error: parsed.status === 413 ? "State too large" : parsed.error },
      { status: parsed.status },
    );
  }

  const state = parsed.data?.state;
  if (typeof state !== "object" || state === null || Array.isArray(state)) {
    return NextResponse.json({ error: "state must be an object" }, { status: 400 });
  }

  const incoming = state as Record<string, unknown>;
  for (const key of Object.keys(incoming)) {
    if (!(PERSISTED_SLICES as string[]).includes(key)) {
      return NextResponse.json({ error: `Unknown slice: ${key}` }, { status: 400 });
    }
    if (!Array.isArray(incoming[key])) {
      return NextResponse.json({ error: `Slice ${key} must be an array` }, { status: 400 });
    }
  }

  // Seed defaults for a brand-new account, then write only the slices the
  // client actually sent so an unrelated concurrent write is not reverted.
  await getOrCreateUserState(user.id);
  await saveUserState(user.id, incoming as unknown as Partial<PersistedState>);

  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
