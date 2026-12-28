import { before, test } from "node:test";
import assert from "node:assert/strict";

process.env.ATLAS_DB_PATH = "memory://";
process.env.MAIL_PROVIDER = "memory";

let db: typeof import("../src/lib/db");
let sec: typeof import("../src/lib/accountSecurity");
let mail: typeof import("../src/lib/mail");
let audit: typeof import("../src/lib/audit");

before(async () => {
  db = await import("../src/lib/db");
  sec = await import("../src/lib/accountSecurity");
  mail = await import("../src/lib/mail");
  audit = await import("../src/lib/audit");
});


const BASE = "https://atlas.example";

function tokenFrom(text: string, path: string): string {
  const match = new RegExp(`${path}\\?token=([^\\s]+)`).exec(text);
  assert.ok(match, `link to ${path} in email`);
  return decodeURIComponent(match[1]);
}

async function makeUser(email: string, password = "originalpass1") {
  const r = await db.createUser("Recovery Test", email, password);
  assert.ok(r.ok);
  if (!r.ok) throw new Error("user");
  return r.user;
}

test("unknown email: no email, no error, same behavior", async () => {
  const before = mail.sentMailForTests().length;
  await assert.doesNotReject(() => sec.requestPasswordReset("ghost@example.com", BASE, {}));
  assert.equal(mail.sentMailForTests().length, before);
});

test("reset: token stored hashed, single use, signs out everywhere", async () => {
  const user = await makeUser("reset@example.com");
  const s1 = await db.createSession(user.id);
  const s2 = await db.createSession(user.id);

  await sec.requestPasswordReset("RESET@example.com", BASE, { ip: "1.1.1.1" });
  const sent = mail.sentMailForTests().at(-1);
  assert.equal(sent?.to, "reset@example.com");
  const token = tokenFrom(sent!.text, `${BASE}/reset-password`);

  const stored = await db.rawQueryForTests("SELECT token_hash FROM auth_tokens WHERE user_id = ?", [user.id]);
  assert.equal(stored.length, 1);
  assert.notEqual(stored[0].token_hash, token, "raw token is never stored");
  assert.equal(stored[0].token_hash, db.sha256(token));

  assert.deepEqual(await sec.resetPasswordWithToken(token, "short", {}), {
    ok: false,
    error: "Password must be at least 8 characters.",
  });
  const ok = await sec.resetPasswordWithToken(token, "brandnewpass1", {});
  assert.deepEqual(ok, { ok: true });

  assert.equal(await db.getSessionUser(s1), null);
  assert.equal(await db.getSessionUser(s2), null);
  assert.equal((await db.verifyCredentials("reset@example.com", "originalpass1")).ok, false);
  assert.equal((await db.verifyCredentials("reset@example.com", "brandnewpass1")).ok, true);

  const again = await sec.resetPasswordWithToken(token, "anotherpass1", {});
  assert.equal(again.ok, false, "token is single use");

  const events = (await audit.listAuditForUser(user.id)).map((e) => e.event);
  assert.ok(events.includes("password_reset_requested"));
  assert.ok(events.includes("password_reset"));
});

test("a newer reset link retires the older one, and expired links fail", async () => {
  const user = await makeUser("rotate@example.com");
  await sec.requestPasswordReset("rotate@example.com", BASE, {});
  const first = tokenFrom(mail.sentMailForTests().at(-1)!.text, `${BASE}/reset-password`);
  await sec.requestPasswordReset("rotate@example.com", BASE, {});
  const second = tokenFrom(mail.sentMailForTests().at(-1)!.text, `${BASE}/reset-password`);
  assert.equal((await sec.resetPasswordWithToken(first, "newpassword1", {})).ok, false);

  await db.rawQueryForTests("UPDATE auth_tokens SET expires_at = ? WHERE token_hash = ?", [
    Date.now() - 1,
    db.sha256(second),
  ]);
  assert.equal((await sec.resetPasswordWithToken(second, "newpassword1", {})).ok, false);

  const expiredToken = await sec.issueToken(user.id, "password_reset", -1000);
  assert.equal(await sec.consumeToken(expiredToken, "password_reset"), null);
});

test("tokens are bound to their purpose", async () => {
  const user = await makeUser("purpose@example.com");
  const t = await sec.issueToken(user.id, "email_verify", sec.VERIFY_TTL_MS);
  assert.equal(await sec.consumeToken(t, "password_reset"), null);
  assert.equal(await sec.consumeToken(t, "email_verify"), user.id);
});

test("email verification marks the account and is single use", async () => {
  const user = await makeUser("verify@example.com");
  assert.equal(user.emailVerified, false);
  await sec.sendVerificationEmail(user, BASE, {});
  const token = tokenFrom(mail.sentMailForTests().at(-1)!.text, `${BASE}/verify-email`);
  assert.deepEqual(await sec.verifyEmailWithToken(token, {}), { ok: true });
  assert.equal((await db.findUserById(user.id))?.emailVerified, true);
  assert.equal((await sec.verifyEmailWithToken(token, {})).ok, false);

  const count = mail.sentMailForTests().length;
  await sec.sendVerificationEmail({ ...user, emailVerified: true }, BASE, {});
  assert.equal(mail.sentMailForTests().length, count, "no email for a verified address");
});

test("password change keeps this session and signs out the others", async () => {
  const user = await makeUser("change@example.com");
  const keep = await db.createSession(user.id);
  const other = await db.createSession(user.id);

  const wrong = await sec.changePassword(user.id, "not-the-password", "freshpassword1", keep, {});
  assert.equal(wrong.ok, false);
  assert.equal(await db.getSessionUser(other) !== null, true, "nothing changes on a wrong password");

  const ok = await sec.changePassword(user.id, "originalpass1", "freshpassword1", keep, {});
  assert.deepEqual(ok, { ok: true });
  assert.notEqual(await db.getSessionUser(keep), null);
  assert.equal(await db.getSessionUser(other), null);
  assert.equal((await db.verifyCredentials("change@example.com", "freshpassword1")).ok, true);
});

test("mail fails closed in production without a provider", () => {
  assert.equal(mail.resolveMailSender({ NODE_ENV: "production" } as NodeJS.ProcessEnv), null);
  assert.equal(
    mail.resolveMailSender({ NODE_ENV: "production", MAIL_PROVIDER: "console" } as NodeJS.ProcessEnv),
    null,
  );
  assert.equal(
    mail.resolveMailSender({ NODE_ENV: "production", RESEND_API_KEY: "re_x" } as NodeJS.ProcessEnv),
    null,
    "MAIL_FROM is required too",
  );
  assert.equal(
    mail.resolveMailSender({
      NODE_ENV: "production",
      RESEND_API_KEY: "re_x",
      MAIL_FROM: "Atlas <a@b.c>",
    } as NodeJS.ProcessEnv)?.name,
    "resend",
  );
  assert.equal(mail.resolveMailSender({ NODE_ENV: "development" } as NodeJS.ProcessEnv)?.name, "console");
});

test("email links never trust the request host in production", () => {
  const forged = new Request("https://evil.example/api/auth/password/forgot");
  assert.throws(() => sec.appBaseUrl(forged, { NODE_ENV: "production" } as NodeJS.ProcessEnv), /APP_URL/);
  assert.equal(
    sec.appBaseUrl(forged, { NODE_ENV: "production", APP_URL: "https://atlas.app/" } as NodeJS.ProcessEnv),
    "https://atlas.app",
  );
  assert.equal(
    sec.appBaseUrl(forged, {
      NODE_ENV: "production",
      VERCEL_PROJECT_PRODUCTION_URL: "atlas-alpha-bice.vercel.app",
    } as NodeJS.ProcessEnv),
    "https://atlas-alpha-bice.vercel.app",
  );
  assert.equal(
    sec.appBaseUrl(new Request("http://localhost:3000/x"), { NODE_ENV: "development" } as NodeJS.ProcessEnv),
    "http://localhost:3000",
  );
});
