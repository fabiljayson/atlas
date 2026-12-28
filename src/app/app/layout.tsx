import type { Metadata } from "next";
import { Suspense } from "react";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { getSessionUser, getOrCreateUserState, hasGoogleTokens } from "@/lib/db";
import { StoreProvider } from "@/lib/store";
import { Shell } from "@/components/Shell";
import { LogoMark } from "@/components/Logo";

export const metadata: Metadata = {
  title: "Atlas",
};

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-dvh items-center justify-center">
          <LogoMark size={36} className="h-9 w-9" />
        </div>
      }
    >
      <AuthedShell>{children}</AuthedShell>
    </Suspense>
  );
}

async function AuthedShell({ children }: { children: React.ReactNode }) {
  // Session checks read the clock (expiry); opt out of prerendering explicitly.
  await connection();
  const cookieStore = await cookies();
  const token = cookieStore.get("atlas_session")?.value ?? "";
  const user = await getSessionUser(token);

  if (!user) redirect("/login");

  const state = await getOrCreateUserState(user.id);
  const googleConnected = await hasGoogleTokens(user.id);

  return (
    <StoreProvider initialState={state} googleConnected={googleConnected}>
      <Shell user={user}>{children}</Shell>
    </StoreProvider>
  );
}
