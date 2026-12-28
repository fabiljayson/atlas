# Security

This document describes how Atlas protects accounts today and what remains for a production hardening pass.

## Authentication model

### Passwords

- Hashed with **scrypt** (`node:crypto`), 64-byte output, cost defaults (N=16384, r=8, p=1).
- Each password gets a **16-byte random salt**, stored alongside the hash (never a shared/static salt).
- Verification uses **`timingSafeEqual`** to avoid timing side channels.
- Minimum length enforced server-side (8 characters), independent of the UI.
- Passwords are never logged, never returned by any API, never placed in URLs.

### Sessions

- Session token: **32 bytes from `crypto.randomBytes`**, issued on signup/login.
- The database stores only the **SHA-256 hash** of the token, so a leaked database dump cannot be replayed as live sessions.
- Cookie: `atlas_session`, **`HttpOnly`**, **`SameSite=Lax`**, `Path=/`, 30-day expiry, **`Secure`** flag in production.
- Server-side expiry check on every validation; expired rows are deleted on read.
- Logout deletes the session row (revocation) and clears the cookie — valid on all devices because validation is DB-backed.

### Rate limiting

- **Login** (`POST /api/auth/login`): before credentials are checked, the request is tested against two buckets — **per account** (5 consecutive failures per 15 minutes) and **per IP** (20 consecutive failures per 15 minutes). Exceeding either returns `429` with a `Retry-After` header. A successful login clears the account bucket so a legitimate user is never locked out by an old failure streak.
- **Signup** (`POST /api/auth/signup`): at most 10 attempts per IP per hour (counted regardless of outcome), to slow mass account creation.
- **Chief** (`POST /api/chief`): 20 messages per account and 60 per IP per 5 minutes, because every call can spend provider tokens.
- **Sync** (`POST /api/sync`): 10 calls per account per 5 minutes; each call fans out to roughly a dozen Google requests.
- **Password reset request** (`POST /api/auth/password/forgot`): 10 per IP per hour (`429`), and 3 per email per hour applied silently (same generic answer, no email sent) so the limit itself reveals nothing.
- **Password reset submit**: 20 per IP per 15 minutes. **Email verification**: 30 per IP per 15 minutes; resend 3 per account per hour. **Password change**: 5 wrong current passwords per account per 15 minutes.
- Implementation: `src/lib/rateLimit.ts`. Counters live in the shared Postgres table `rate_limits` (key, count, reset_at), so every serverless instance sees the same numbers. Each hit is a single `INSERT ... ON CONFLICT DO UPDATE ... RETURNING`, which resets an expired window or increments a live one atomically; expired rows are swept opportunistically. `ATLAS_RATE_LIMIT_STORE=memory` selects a per-process Map for unit tests only and is refused in production.
- `clientIp` uses `x-real-ip` on Vercel (set by the platform edge, not forgeable by the caller); elsewhere it reads the **rightmost** `X-Forwarded-For` entry, which is the address appended by the nearest proxy. A direct connection falls back to a single shared bucket.

### Route protection (defense in depth)

1. **`src/proxy.ts`** — pre-render gate. `/app/*` without a session cookie receives a hard `307` to `/login` before any dashboard HTML exists.
2. **`app/app/layout.tsx`** — validates the token against the database on every request (streamed inside `Suspense`). Stale or forged cookies are rejected even if a cookie is present.

### Account deletion

- `POST /api/account/delete` requires a **valid session and the current password** (reauthentication) before anything is removed, so a hijacked tab or stray click cannot erase an account. The settings UI also demands an explicit acknowledgment checkbox in a dialog that spells out every consequence first.
- Reauthentication attempts are rate limited like login, in **separate buckets** (`delete:email:*`, `delete:ip:*`) so abuse of one flow cannot lock the other.
- No second copy survives: `deleteUserAccount` (in `lib/db.ts`) removes `sessions`, `user_state`, `google_tokens` and the `users` row in a single transaction, which revokes **every session on every device** because validation is DB-backed per request.
- The settings page re-checks the session server-side inside a Suspense boundary (cacheComponents requirement) and returns null renders for invalid sessions.
- Deletion also removes the account's `auth_tokens` and `audit_log` rows.
- Deletion is covered by tests: `tests/account-deletion.test.ts` runs the real Postgres logic (embedded PGlite) through node:test against a throwaway in-memory database.

### Password reset and email verification

- Tokens are 32 random bytes (base64url), emailed once and stored only as a **SHA-256 hash** in `auth_tokens` with a purpose (`password_reset` or `email_verify`), an expiry (30 minutes for reset, 24 hours for verification) and `used_at`.
- **Single use**: a token is consumed by one atomic `UPDATE ... WHERE used_at IS NULL AND expires_at > now RETURNING user_id`, so two concurrent submits cannot both succeed. Issuing a new token retires older unused ones for the same purpose.
- **No account enumeration**: `POST /api/auth/password/forgot` always returns the same message. The lookup and the email run after the response (`after()`), so timing does not reveal whether the account exists either.
- **Reset signs out everywhere**: a successful reset deletes every session for the account and clears the cookie on the current device. Following the emailed link also marks the email as verified.
- **Password change** (`POST /api/account/password`) requires the current password and signs out every other device, keeping only the current session.
- Verification links open a page that posts the token on a button press, so mail-client link scanners cannot spend it with a GET.
- Email links are built from `APP_URL` (or Vercel's `VERCEL_PROJECT_PRODUCTION_URL`), never from the request `Host` header in production, so a forged host cannot plant an attacker's domain in a reset link.
- Mail goes through `src/lib/mail.ts`: Resend when `RESEND_API_KEY` and `MAIL_FROM` are set, the server console in development, an in-memory outbox in tests. In production with no provider it **fails closed**: the forgot endpoint answers `503` for every address (so it reveals nothing) and no flow pretends an email was sent.

### Audit log

- `audit_log` records security events per account: signup, login success and failure (bad credentials or rate limited), logout, password change, password reset requested and completed, verification email sent, email verified, Google connect and disconnect, Google token refresh failure, and settings changes (name).
- Each row has the event, time, client IP, user agent (truncated) and a small JSON detail. Secrets never go in it. A failure for an unknown email stores a salted hash fingerprint instead of the address.
- Writes never throw into the request; a failed insert is logged to the server console.
- The owner sees their latest events in Settings (Security activity) and can read them from `GET /api/account/audit?limit=50`. Rows are deleted with the account.

### Credential handling

- Login failures return the same message for unknown email and wrong password (`Invalid email or password.`) to avoid account enumeration; rate-limit responses do not reveal whether the account exists (the same `429` fires on the per-IP bucket).
- Signup returns `409` for an existing email — an accepted trade-off for this product stage; flagged as a hardening item below.
- All input is validated server-side in the route handlers (email shape, name length, password length) before touching the database.
- All SQL uses **prepared statements** (no string interpolation), so inputs cannot inject SQL.
- Every JSON body is read through `src/lib/http.ts` with a byte ceiling before parsing: 16 KB for login/signup, 4 KB for deletion reauthentication, 256 KB for chief, 2 MB for state. This prevents unauthenticated memory exhaustion and stops an oversized password from reaching `scrypt`.
- `GET/PUT /api/state` and `POST /api/chief` require a valid session; the state endpoint enforces a slice whitelist and array-shaped values, so a client cannot write arbitrary keys or oversized blobs. Both responses are `Cache-Control: no-store`.
- Writes are slice-scoped: `/api/state` saves only the slices present in the request, and Google sync writes only the four slices it owns, so a slow sync cannot revert a concurrent chat or objective save.
### AI chief of staff

- The LLM is called server-side only (`src/lib/askChief.ts`, reached via session-gated `POST /api/chief`); provider keys (Gemini, OpenAI, Anthropic) live in environment variables and never reach the browser. The Gemini key is sent as an `x-goog-api-key` header, never in a URL or client code.
- The prompt embeds the user's own tasks, objectives and file summaries (file summaries are truncated to 160 characters, lists capped), and the system prompt forbids anything beyond short, professional answers.
- No key configured, or any provider failure (bad key, timeout, quota, 5xx): the endpoint silently falls through to the next configured provider, then to the deterministic rule engine. Nothing errors out, nothing leaks.

## Transport and browser-level protections

- Auth cookies are `Secure` when `NODE_ENV=production`; deploy behind HTTPS.
- `SameSite=Lax` blocks cross-site POSTs carrying the session cookie (CSRF mitigation for state-changing routes).
- `next.config.ts` applies `src/lib/securityHeaders.ts` to every route: a full `Content-Security-Policy`, `Strict-Transport-Security: max-age=63072000; includeSubDomains` (production only), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` (camera, microphone, geolocation, payment, usb off), `Cross-Origin-Opener-Policy: same-origin`.
- CSP: `default-src 'self'`; scripts, styles, fonts, images and `connect-src` from this origin only; `object-src 'none'`; `base-uri 'self'`; `form-action 'self'`; `frame-ancestors 'none'`; `frame-src 'none'`. Google OAuth is a top-level redirect and every AI provider call is server-side, so no third-party origin is allowed.
- Trade-off: `script-src` and `style-src` include `'unsafe-inline'`. Atlas uses Cache Components, so most pages ship a static shell prerendered at build time, and a per-request nonce cannot be stamped into it; a nonce policy would either block Next's inline bootstrap or force every page dynamic. Moving to nonces means rendering every page per request (see the Next.js CSP guide) and is listed below.
- The database file (`atlas.db`) is excluded from version control via `.gitignore`; `.env.local` (keys) is excluded, `.env.example` is committed with placeholders only.

## Known limitations (roadmap before production)

| Gap | Plan |
|---|---|
| ~~No rate limiting / lockout on `/api/auth/login`~~ | Done; shared Postgres store since 0.6.0 |
| ~~No password reset or email verification~~ | Done in 0.6.0 (hashed single-use tokens, generic responses) |
| Signup reveals existing accounts (409) | Move to neutral "check your email" flow when mail sending exists |
| No CSRF token (relies on SameSite) | Add origin checks if cookie policy ever changes |
| ~~No audit log of logins/sessions~~ | Done in 0.6.0 (`audit_log`, visible in Settings) |
| CSP allows inline scripts and styles | Move to per-request nonces if pages can render dynamically; requires dropping static shells |
| Unverified emails can still use the app | Decide whether to gate Google connect or AI on a confirmed email |
| Backup retention policy for `atlas.db` is undefined | Document operator backup/deletion limits before production (tracked in docs/LEGAL_COMPLIANCE.md) |
| ~~No CSP / HSTS headers in app config~~ | Done: full CSP, HSTS, frame denial, Permissions-Policy |
| Google OAuth needs credentials | Wired end to end (`gmail.readonly`, `calendar.readonly`, `tasks.readonly`, `drive.readonly`); add `GOOGLE_CLIENT_SECRET` and reconnect to grant scopes |
| Dev runs plain HTTP | Expected locally; production must terminate TLS upstream |

## Reporting a vulnerability

Open a private security advisory on the repository (or contact the maintainer directly). Please include reproduction steps and impact; expect an acknowledgment within a few days. Do not file public issues for exploitable vulnerabilities.
