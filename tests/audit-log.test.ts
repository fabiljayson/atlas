import { before, test } from "node:test";
import assert from "node:assert/strict";

process.env.ATLAS_DB_PATH = "memory://";

let db: typeof import("../src/lib/db");
let audit: typeof import("../src/lib/audit");

before(async () => {
  db = await import("../src/lib/db");
  audit = await import("../src/lib/audit");
});


test("audit entries are written and only readable by their owner", async () => {
  const a = await db.createUser("Audit A", "audit-a@example.com", "longpassword1");
  const b = await db.createUser("Audit B", "audit-b@example.com", "longpassword2");
  assert.ok(a.ok && b.ok);
  if (!a.ok || !b.ok) return;

  await audit.recordAudit(a.user.id, "login_success", { ip: "1.2.3.4", userAgent: "test" });
  await audit.recordAudit(a.user.id, "settings_change", {}, { field: "name" });
  await audit.recordAudit(b.user.id, "logout", {});

  const aEntries = await audit.listAuditForUser(a.user.id);
  assert.deepEqual(
    aEntries.map((e) => e.event).sort(),
    ["login_success", "settings_change"],
  );
  assert.equal(aEntries.find((e) => e.event === "login_success")?.ip, "1.2.3.4");
  assert.deepEqual(aEntries.find((e) => e.event === "settings_change")?.detail, { field: "name" });
  const bEntries = await audit.listAuditForUser(b.user.id);
  assert.deepEqual(bEntries.map((e) => e.event), ["logout"]);
});

test("failures for unknown emails store a fingerprint, never the address", async () => {
  await audit.recordAudit(null, "login_failure", {}, { email: audit.emailFingerprint("Nobody@Example.com") });
  const rows = await db.rawQueryForTests("SELECT detail FROM audit_log WHERE user_id IS NULL");
  assert.equal(rows.length, 1);
  assert.ok(!String(rows[0].detail).includes("nobody@example.com"));
  assert.equal(audit.emailFingerprint("nobody@example.com"), audit.emailFingerprint(" NOBODY@example.com "));
});

test("an audit write failure never throws into the request", async () => {
  const errors: unknown[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => errors.push(args);
  try {
    // user 999999 does not exist: the foreign key rejects the insert.
    await assert.doesNotReject(() => audit.recordAudit(999999, "logout"));
    assert.equal(errors.length, 1);
  } finally {
    console.error = original;
  }
});

test("account deletion removes the owner's audit entries", async () => {
  const c = await db.createUser("Audit C", "audit-c@example.com", "longpassword3");
  assert.ok(c.ok);
  if (!c.ok) return;
  await audit.recordAudit(c.user.id, "signup");
  await db.deleteUserAccount(c.user.id);
  const rows = await db.rawQueryForTests("SELECT 1 FROM audit_log WHERE user_id = ?", [c.user.id]);
  assert.equal(rows.length, 0);
});
