import { cookies } from "next/headers";
import { getSessionUser, type SessionUser } from "./db";

export const SESSION_COOKIE = "atlas_session";

/** The signed-in user for this request, with the raw session token. */
export async function currentSession(): Promise<{ user: SessionUser; token: string } | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value ?? "";
  const user = await getSessionUser(token);
  return user ? { user, token } : null;
}
