# Google OAuth verification

Atlas reads Gmail, Calendar, Tasks and Drive. Google classes these scopes as:

| Scope | Class | What a public launch needs |
|---|---|---|
| `calendar.readonly` | Sensitive | OAuth verification (brand + data access review, demo video) |
| `tasks.readonly` | Sensitive | Same as above |
| `gmail.readonly` | **Restricted** | Verification **plus** a CASA security assessment by a Google-approved assessor, renewed every 12 months |
| `drive.readonly` | **Restricted** | Same as Gmail |

Sources: Google's [restricted scope list](https://support.google.com/cloud/answer/13464325) and
[restricted scope verification guide](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification) (checked 2026-12-12).

Until verified, the app stays in **Testing** mode: only listed test users can connect, they see
an "unverified app" warning, and refresh tokens expire quickly (users must reconnect).

## Recommended path

1. **Now (beta):** keep the consent screen in Testing and add beta users as test users.
2. **Public launch, fast:** set `GOOGLE_RESTRICTED_SCOPES=off`. Atlas then asks only for
   Calendar + Tasks (sensitive scopes, no security assessment). Mail and Drive panels show
   their empty states.
3. **Full launch:** pass restricted-scope verification + CASA, then remove the flag.
   Budget several weeks.

## Checklist before submitting

### Brand verification (2–3 business days)
- [ ] Production domain bought and verified in Google Search Console (same Google account as the Cloud project owner/editor).
- [ ] Separate Google Cloud projects for testing and production.
- [ ] Public home page on that domain describing what Atlas does, linking the privacy policy and terms.
- [ ] Privacy policy on the same domain that says how Google user data is accessed, used, stored and shared, and that complies with Google's **Limited Use** rules (no ads, no selling, no human reading except with consent/security/legal). Fill every `Ph` placeholder in `/privacy` and `/terms`.
- [ ] OAuth Branding page: app name "Atlas", logo, support email, developer contact, home/privacy/terms URLs, authorized domain. Click **Verify Branding**, then **Publish branding**.

### Data access verification
- [ ] Declare exactly the scopes in `src/lib/google.ts` on the Data Access page; delete OAuth clients not used in production.
- [ ] Justify each scope (why a narrower one is not enough):
  - Gmail: ranking unread mail by urgency needs message headers + snippets; `gmail.metadata` is also restricted and lacks snippets.
  - Drive: second brain summarizes the user's documents; `drive.file` only sees files Atlas created.
- [ ] Unlisted YouTube demo video (English): sign in, the consent screen showing the app name and the client ID in the address bar, then each scope in use (mail triage, calendar strip, tasks, second brain), then disconnect and account deletion.

### Security assessment (restricted scopes only)
- [ ] Choose an assessor from the App Defense Alliance CASA list once Google asks; expect a cost and a yearly renewal.
- [ ] Ready evidence: tokens encrypted at rest (AES-256-GCM, `src/lib/crypto.ts`), TLS everywhere, scrypt passwords, session revocation, rate limiting, account deletion that removes Google data (`tests/account-deletion.test.ts`), no tokens or user data in logs.
- [ ] Still open before CASA: CSP/HSTS headers, shared rate-limit store, audit log, password reset + email verification (see `docs/SECURITY.md`).
