import { Suspense } from "react";
import { VerifyEmailForm } from "@/components/authForms";

export const metadata = { title: "Atlas | Confirm your email", referrer: "no-referrer" };

export default function VerifyEmailPage() {
  return (
    <Suspense fallback={<div className="min-h-dvh" />}>
      <VerifyEmailForm />
    </Suspense>
  );
}
