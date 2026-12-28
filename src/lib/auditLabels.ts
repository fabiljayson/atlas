/** Plain-language labels for audit events. Safe to import from client code. */
export const AUDIT_LABELS: Record<string, string> = {
  signup: "Account created",
  login_success: "Signed in",
  login_failure: "Sign-in attempt failed",
  logout: "Signed out",
  password_change: "Password changed",
  password_reset_requested: "Password reset requested",
  password_reset: "Password reset",
  email_verification_sent: "Verification email sent",
  email_verified: "Email verified",
  google_connect: "Google connected",
  google_disconnect: "Google disconnected",
  google_token_refresh_failed: "Google access could not be refreshed",
  settings_change: "Settings changed",
};
