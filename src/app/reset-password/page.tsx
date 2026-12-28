import { Suspense } from "react";
import { ResetPasswordForm } from "@/components/authForms";

export const metadata = { title: "Atlas | Choose a new password", referrer: "no-referrer" };

// useSearchParams needs a Suspense boundary with Cache Components on.
export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<div className="min-h-dvh" />}>
      <ResetPasswordForm />
    </Suspense>
  );
}
