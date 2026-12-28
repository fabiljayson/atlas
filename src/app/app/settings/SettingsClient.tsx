"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Field, inputClass, Modal, Panel, PanelHeader } from "@/components/ui";
import { cn } from "@/components/ui";
import { AUDIT_LABELS } from "@/lib/auditLabels";

export interface ActivityItem {
  id: number;
  event: string;
  ip: string | null;
  createdAt: number;
}

async function sendJson(path: string, method: string, body?: unknown) {
  const res = await fetch(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; name?: string };
  return { ok: res.ok, data };
}

function Message({ tone, children }: { tone: "error" | "ok"; children: React.ReactNode }) {
  return (
    <p
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "rounded-lg border px-3 py-2 text-[12.5px]",
        tone === "error"
          ? "border-critical/30 bg-critical/10 text-critical-ink"
          : "border-line bg-panel-2 text-ink-dim",
      )}
    >
      {children}
    </p>
  );
}

export function SettingsClient({
  name,
  email,
  emailVerified,
  googleConnected,
  activity,
}: {
  name: string;
  email: string;
  emailVerified: boolean;
  googleConnected: boolean;
  activity: ActivityItem[];
}) {
  const router = useRouter();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [google, setGoogle] = useState(googleConnected);
  const [googleBusy, setGoogleBusy] = useState(false);

  const disconnectGoogle = async () => {
    setGoogleBusy(true);
    try {
      await fetch("/api/google/disconnect", { method: "DELETE" });
      setGoogle(false);
    } finally {
      setGoogleBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <AccountPanel name={name} email={email} emailVerified={emailVerified} />
      <PasswordPanel />
      <Panel>
        <PanelHeader title="Google connection" meta={google ? "connected" : "not connected"} />
        <div className="px-4 py-4">
          {google ? (
            <div className="space-y-3">
              <p className="text-[13px] leading-relaxed text-ink-dim">
                Disconnecting removes the stored Google tokens from Atlas. Information already
                copied into your dashboard (mails, events, tasks, files) stays until account
                deletion. Disconnecting does not revoke access inside your Google account (manage
                that at myaccount.google.com/permissions).
              </p>
              <Button variant="outline" onClick={disconnectGoogle} disabled={googleBusy}>
                {googleBusy ? "Disconnecting…" : "Disconnect Google"}
              </Button>
            </div>
          ) : (
            <p className="text-[13px] text-ink-dim">
              No Google account is connected. Nothing in Atlas touches your Gmail, Calendar,
              Tasks or Drive right now.
            </p>
          )}
        </div>
      </Panel>

      <ActivityPanel activity={activity} />

      <Panel className="border-critical/30">
        <PanelHeader title="Danger zone" meta="permanent" />
        <div className="px-4 py-4">
          <p className="max-w-[55ch] text-[13px] leading-relaxed text-ink-dim">
            Deleting your account removes your dashboard data (tasks, objectives, files,
            check-ins, chat, drafts), your synced Google tokens and your login. This is
            permanent and cannot be undone.
          </p>
          <Button variant="outline" className="mt-3" onClick={() => setDeleteOpen(true)}>
            Delete my account...
          </Button>
        </div>
      </Panel>

      <DeleteDialog open={deleteOpen} onClose={() => setDeleteOpen(false)} router={router} />
    </div>
  );
}

function AccountPanel({
  name,
  email,
  emailVerified,
}: {
  name: string;
  email: string;
  emailVerified: boolean;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "ok"; text: string } | null>(null);

  const saveName = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const { ok, data } = await sendJson("/api/account/profile", "PATCH", { name: draft });
      if (!ok) {
        setMessage({ tone: "error", text: data.error ?? "Your name could not be saved." });
      } else {
        setEditing(false);
        setMessage({ tone: "ok", text: "Your name is saved." });
        router.refresh();
      }
    } catch {
      setMessage({ tone: "error", text: "Network error. Please try again." });
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const { ok, data } = await sendJson("/api/auth/verify-email/send", "POST");
      setMessage(
        ok
          ? { tone: "ok", text: `A confirmation link is on its way to ${email}.` }
          : { tone: "error", text: data.error ?? "The email could not be sent." },
      );
    } catch {
      setMessage({ tone: "error", text: "Network error. Please try again." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel>
      <PanelHeader title="Account" />
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-6 gap-y-3 px-4 py-4 text-[13.5px]">
        <dt className="text-ink-dim">Name</dt>
        <dd className="text-ink">
          {editing ? (
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void saveName();
              }}
            >
              <input
                aria-label="Name"
                className={cn(inputClass, "max-w-xs")}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                autoComplete="name"
              />
              <Button size="sm" variant="primary" type="submit" disabled={busy || draft.trim().length < 2}>
                Save
              </Button>
              <Button
                size="sm"
                variant="ghost"
                type="button"
                onClick={() => {
                  setEditing(false);
                  setDraft(name);
                }}
              >
                Cancel
              </Button>
            </form>
          ) : (
            <span className="flex items-center gap-3">
              {name}
              <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
                Edit
              </Button>
            </span>
          )}
        </dd>
        <dt className="text-ink-dim">Email</dt>
        <dd className="flex flex-wrap items-center gap-3 text-ink">
          {email}
          <span className="font-mono text-[11px] tracking-wide text-ink-faint uppercase">
            {emailVerified ? "confirmed" : "not confirmed"}
          </span>
          {emailVerified ? null : (
            <Button size="sm" variant="outline" onClick={() => void resend()} disabled={busy}>
              Send confirmation link
            </Button>
          )}
        </dd>
      </dl>
      {message ? (
        <div className="px-4 pb-3">
          <Message tone={message.tone}>{message.text}</Message>
        </div>
      ) : null}
      <p className="border-t border-line-soft px-4 py-3 text-[12.5px] leading-relaxed text-ink-dim">
        Atlas is intended for people aged 16 and over. See the{" "}
        <Link href="/privacy" className="text-indigo hover:underline">
          privacy policy
        </Link>{" "}
        for what is stored and why, and{" "}
        <Link href="/terms" className="text-indigo hover:underline">
          terms of use
        </Link>
        .
      </p>
    </Panel>
  );
}

function PasswordPanel() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "ok"; text: string } | null>(null);

  const submit = async () => {
    if (next !== confirm) {
      setMessage({ tone: "error", text: "The two new passwords do not match." });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const { ok, data } = await sendJson("/api/account/password", "POST", {
        currentPassword: current,
        newPassword: next,
      });
      if (!ok) {
        setMessage({ tone: "error", text: data.error ?? "Your password could not be changed." });
      } else {
        setCurrent("");
        setNext("");
        setConfirm("");
        setMessage({
          tone: "ok",
          text: "Your password is changed. Other devices have been signed out.",
        });
      }
    } catch {
      setMessage({ tone: "error", text: "Network error. Please try again." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel>
      <PanelHeader title="Password" />
      <form
        className="space-y-3 px-4 py-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label="Current password">
          <input
            type="password"
            autoComplete="current-password"
            className={inputClass}
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />
        </Field>
        <Field label="New password">
          <input
            type="password"
            autoComplete="new-password"
            className={inputClass}
            value={next}
            onChange={(e) => setNext(e.target.value)}
            placeholder="At least 8 characters"
          />
        </Field>
        <Field label="Confirm new password">
          <input
            type="password"
            autoComplete="new-password"
            className={inputClass}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </Field>
        {message ? <Message tone={message.tone}>{message.text}</Message> : null}
        <Button
          type="submit"
          variant="outline"
          disabled={busy || !current || next.length < 8 || !confirm}
        >
          {busy ? "Saving..." : "Change password"}
        </Button>
      </form>
    </Panel>
  );
}

function ActivityPanel({ activity }: { activity: ActivityItem[] }) {
  return (
    <Panel>
      <PanelHeader title="Security activity" meta={`last ${activity.length}`} />
      {activity.length === 0 ? (
        <p className="px-4 py-4 text-[13px] text-ink-dim">Nothing recorded yet.</p>
      ) : (
        <ul className="divide-y divide-line-soft">
          {activity.map((item) => (
            <li key={item.id} className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-2.5">
              <span className="text-[13px] text-ink">{AUDIT_LABELS[item.event] ?? item.event}</span>
              <span className="font-mono text-[11px] text-ink-faint" suppressHydrationWarning>
                {new Date(item.createdAt).toLocaleString([], {
                  month: "short",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
                {item.ip ? ` from ${item.ip}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="border-t border-line-soft px-4 py-3 text-[12.5px] leading-relaxed text-ink-dim">
        If something here was not you, change your password. That signs out every other device.
      </p>
    </Panel>
  );
}

function DeleteDialog({
  open,
  onClose,
  router,
}: {
  open: boolean;
  onClose: () => void;
  router: ReturnType<typeof useRouter>;
}) {
  const [password, setPassword] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    if (loading) return;
    setPassword("");
    setAcknowledged(false);
    setError(null);
    onClose();
  };

  const submit = async () => {
    if (loading || !password || !acknowledged) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/account/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Deletion failed. Try again.");
        setLoading(false);
        return;
      }
      // Cookie is cleared by the server; leave the app entirely.
      router.push("/");
      router.refresh();
    } catch {
      setError("Network error. Nothing was deleted. Try again.");
      setLoading(false);
    }
  };

  return (
    <Modal open={open} onClose={close} title="Delete your account" width="max-w-xl">
      <p className="text-[13px] leading-relaxed text-ink-dim">
        This permanently removes:
      </p>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-[13px] leading-relaxed text-ink-dim">
        <li>Your name, email and password hash</li>
        <li>Dashboard data: tasks, objectives, files, check-ins, chat history, drafts</li>
        <li>Stored Google tokens and every active session (you are signed out everywhere)</li>
      </ul>
      <p className="mt-3 text-[13px] leading-relaxed text-ink-dim">
        This cannot be undone. Copies already sent to an AI provider by a chat message are not
        retrievable by Atlas after deletion; see the{" "}
        <Link href="/privacy" className="text-indigo hover:underline">
          privacy policy
        </Link>{" "}
        for the details and current limits.
      </p>
      <div className="mt-5 space-y-4">
        <Field label="Password">
          <input
            type="password"
            autoComplete="current-password"
            className={inputClass}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Confirm your password"
          />
        </Field>
        <label className="flex items-start gap-3">
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(e) => setAcknowledged(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-indigo)]"
          />
          <span className="text-[13px] text-ink-dim">
            I understand my account and data will be permanently deleted.
          </span>
        </label>
        {error ? (
          <p
            role="alert"
            className="rounded-lg border border-critical/30 bg-critical/10 px-3 py-2 text-[12.5px] text-critical-ink"
          >
            {error}
          </p>
        ) : null}
        <div className={cn("flex justify-end gap-2 pt-1")}>
          <Button variant="ghost" onClick={close} disabled={loading}>
            Cancel
          </Button>
          <Button
            variant="primary"
            className="bg-critical hover:bg-critical-deep"
            onClick={submit}
            disabled={loading || !password || !acknowledged}
          >
            {loading ? "Deleting…" : "Delete permanently"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
