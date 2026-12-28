import { Suspense } from "react";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { getSessionUser, hasGoogleTokens } from "@/lib/db";
import { listAuditForUser } from "@/lib/audit";
import { SettingsClient } from "./SettingsClient";

export const metadata = {
  title: "Atlas — account settings",
};

// cacheComponents is on: cookies/DB access must sit inside a Suspense boundary.
export default function SettingsPage() {
  return (
    <Suspense fallback={<div className="h-64" />}>
      <SettingsData />
    </Suspense>
  );
}

async function SettingsData() {
  await connection();
  const cookieStore = await cookies();
  const token = cookieStore.get("atlas_session")?.value ?? "";
  const user = await getSessionUser(token);
  if (!user) return null; // layout guard already redirects unauthenticated users
  const googleConnected = await hasGoogleTokens(user.id);
  const activity = await listAuditForUser(user.id, 20);

  return (
    <SettingsClient
      name={user.name}
      email={user.email}
      emailVerified={user.emailVerified}
      googleConnected={googleConnected}
      activity={activity.map((entry) => ({
        id: entry.id,
        event: entry.event,
        ip: entry.ip,
        createdAt: entry.createdAt,
      }))}
    />
  );
}
