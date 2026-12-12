import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";

const dbFile = path.join(mkdtempSync(path.join(tmpdir(), "atlas-enc-")), "atlas-test.db");
process.env.ATLAS_DB_PATH = dbFile;
process.env.ATLAS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");

test("encryptSecret round-trips and never returns plaintext", async () => {
  const { encryptSecret, decryptSecret } = await import("../src/lib/crypto");
  const a = encryptSecret("ya29.secret-access-token");
  const b = encryptSecret("ya29.secret-access-token");
  assert.notEqual(a, b, "random IV per encryption");
  assert.ok(!a.includes("ya29"), "ciphertext hides the token");
  assert.equal(decryptSecret(a), "ya29.secret-access-token");
  assert.equal(decryptSecret("legacy-plain"), "legacy-plain", "legacy rows still readable");
});

test("tampered ciphertext is rejected", async () => {
  const { encryptSecret, decryptSecret } = await import("../src/lib/crypto");
  const enc = encryptSecret("token");
  const parts = enc.split(":");
  parts[3] = Buffer.from("tampered").toString("base64");
  assert.throws(() => decryptSecret(parts.join(":")));
});

test("Google tokens are stored encrypted and read back decrypted", async () => {
  const db = await import("../src/lib/db");
  const u = await db.createUser("Tok Test", "tok@example.com", "longpassword9");
  assert.ok(u.ok);
  if (!u.ok) return;
  await db.saveGoogleTokens(u.user.id, {
    accessToken: "ya29.plain-access",
    refreshToken: "1//plain-refresh",
    expiresAt: Date.now() + 3_600_000,
    scope: "gmail.readonly",
  });

  const raw = createClient({ url: `file:${dbFile}` });
  const row = (await raw.execute("SELECT access_token, refresh_token FROM google_tokens")).rows[0];
  assert.ok(String(row.access_token).startsWith("v1:"));
  assert.ok(!String(row.access_token).includes("plain-access"));
  assert.ok(!String(row.refresh_token).includes("plain-refresh"));
  raw.close();

  const loaded = await db.loadGoogleTokens(u.user.id);
  assert.equal(loaded?.accessToken, "ya29.plain-access");
  assert.equal(loaded?.refreshToken, "1//plain-refresh");
  assert.equal(await db.hasGoogleTokens(u.user.id), true);
});
