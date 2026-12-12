import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * Field-level encryption for secrets at rest (Google OAuth tokens).
 *
 * AES-256-GCM. Ciphertext format: "v1:<iv b64>:<tag b64>:<data b64>".
 * Key: ATLAS_ENCRYPTION_KEY, 32 random bytes as base64 or 64 hex chars
 * (generate with `openssl rand -base64 32`). Required in production; in
 * development a fixed key derived from a constant is used so the app still
 * runs with no configuration, and a warning is printed once.
 *
 * Values without the "v1:" prefix are treated as legacy plaintext and returned
 * as-is, so existing rows keep working and are re-encrypted on next write.
 */

const PREFIX = "v1:";
let cachedKey: Buffer | null = null;
let warned = false;

function loadKey(): Buffer {
  if (cachedKey) return cachedKey;
  const raw = process.env.ATLAS_ENCRYPTION_KEY?.trim();
  if (raw) {
    const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
    if (key.length !== 32) {
      throw new Error("ATLAS_ENCRYPTION_KEY must be 32 bytes (base64 or 64 hex chars).");
    }
    cachedKey = key;
    return key;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("ATLAS_ENCRYPTION_KEY is required in production.");
  }
  if (!warned) {
    console.warn("[atlas] ATLAS_ENCRYPTION_KEY not set; using an insecure development key.");
    warned = true;
  }
  cachedKey = createHash("sha256").update("atlas-dev-only-key").digest();
  return cachedKey;
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", loadKey(), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString("base64")}:${tag.toString("base64")}:${data.toString("base64")}`;
}

export function decryptSecret(stored: string): string {
  if (!stored.startsWith(PREFIX)) return stored; // legacy plaintext row
  const [ivB64, tagB64, dataB64] = stored.slice(PREFIX.length).split(":");
  const decipher = createDecipheriv("aes-256-gcm", loadKey(), Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(dataB64, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

export function encryptNullable(value: string | null): string | null {
  return value === null ? null : encryptSecret(value);
}

export function decryptNullable(value: string | null): string | null {
  return value === null ? null : decryptSecret(value);
}
