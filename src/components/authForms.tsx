"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { Spinner } from "@phosphor-icons/react";
import { AuthError, AuthShell } from "./auth";
import { Button, Field, inputClass } from "./ui";

async function postJson(path: string, body: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, data };
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <p
      role="status"
      className="rounded-lg border border-line bg-panel-2 px-3 py-2 text-[13px] leading-relaxed text-ink-dim"
    >
      {children}
    </p>
  );
}

export function ForgotPasswordForm() {
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const submit = async () => {
    setLoading(true);
    setError(null);
    try {
      const { ok, data } = await postJson("/api/auth/password/forgot", { email });
      if (!ok) setError(String(data.error ?? "Something went wrong. Please try again."));
      else setDone(String(data.message ?? "If an account exists for that email, a reset link is on its way."));
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell
      title="Reset your password"
      subtitle="Enter the email you use for Atlas and we will send you a link."
      footer={
        <>
          Remembered it?{" "}
          <Link href="/login" className="font-medium text-indigo hover:underline">
            Back to log in
          </Link>
        </>
      }
    >
      {done ? (
        <Notice>{done}</Notice>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <AuthError error={error} />
          <Field label="Email">
            <input
              type="email"
              autoComplete="email"
              className={inputClass}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              required
            />
          </Field>
          <Button type="submit" variant="primary" className="w-full" disabled={loading || !email}>
            {loading ? <Spinner size={15} className="animate-spin" /> : null}
            {loading ? "Sending..." : "Send reset link"}
          </Button>
        </form>
      )}
    </AuthShell>
  );
}

export function ResetPasswordForm() {
  const token = useSearchParams().get("token") ?? "";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async () => {
    if (password !== confirm) {
      setError("The two passwords do not match.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const { ok, data } = await postJson("/api/auth/password/reset", { token, password });
      if (!ok) setError(String(data.error ?? "Something went wrong. Please try again."));
      else setDone(true);
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell
      title="Choose a new password"
      subtitle="Once it is saved, you will be signed out on every device."
      footer={
        <Link href="/login" className="font-medium text-indigo hover:underline">
          Back to log in
        </Link>
      }
    >
      {!token ? (
        <Notice>
          This link is incomplete. Request a new one from{" "}
          <Link href="/forgot-password" className="text-indigo hover:underline">
            the reset page
          </Link>
          .
        </Notice>
      ) : done ? (
        <Notice>
          Your password has been updated. You can{" "}
          <Link href="/login" className="text-indigo hover:underline">
            log in
          </Link>{" "}
          with it now.
        </Notice>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <AuthError error={error} />
          <Field label="New password">
            <input
              type="password"
              autoComplete="new-password"
              className={inputClass}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 8 characters"
              required
              minLength={8}
            />
          </Field>
          <Field label="Confirm new password">
            <input
              type="password"
              autoComplete="new-password"
              className={inputClass}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              placeholder="Type it again"
              required
              minLength={8}
            />
          </Field>
          <Button
            type="submit"
            variant="primary"
            className="w-full"
            disabled={loading || password.length < 8 || !confirm}
          >
            {loading ? <Spinner size={15} className="animate-spin" /> : null}
            {loading ? "Saving..." : "Save new password"}
          </Button>
        </form>
      )}
    </AuthShell>
  );
}

export function VerifyEmailForm() {
  const token = useSearchParams().get("token") ?? "";
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async () => {
    setLoading(true);
    setError(null);
    try {
      const { ok, data } = await postJson("/api/auth/verify-email", { token });
      if (!ok) setError(String(data.error ?? "Something went wrong. Please try again."));
      else setDone(true);
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell
      title="Confirm your email"
      subtitle="One click and your address is confirmed."
      footer={
        <Link href="/app" className="font-medium text-indigo hover:underline">
          Go to Atlas
        </Link>
      }
    >
      {!token ? (
        <Notice>This link is incomplete. You can send a new one from Settings.</Notice>
      ) : done ? (
        <Notice>Thank you. Your email is confirmed.</Notice>
      ) : (
        <div className="space-y-4">
          <AuthError error={error} />
          <Button variant="primary" className="w-full" onClick={() => void submit()} disabled={loading}>
            {loading ? <Spinner size={15} className="animate-spin" /> : null}
            {loading ? "Confirming..." : "Confirm my email"}
          </Button>
        </div>
      )}
    </AuthShell>
  );
}
