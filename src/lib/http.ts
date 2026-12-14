/**
 * Bounded request-body helpers for route handlers.
 *
 * `request.json()` reads and parses an unbounded body, which lets anyone
 * allocate memory before validation runs. Every handler that accepts a JSON
 * body should read it through here so the byte ceiling is enforced first.
 */

const encoder = new TextEncoder();

export type JsonBodyResult<T> =
  | { ok: true; data: T | null }
  | { ok: false; status: number; error: string };

export async function readJsonBody<T = unknown>(
  request: Request,
  maxBytes: number,
): Promise<JsonBodyResult<T>> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false, status: 413, error: "Request too large." };
  }

  const raw = await request.text().catch(() => "");
  if (encoder.encode(raw).byteLength > maxBytes) {
    return { ok: false, status: 413, error: "Request too large." };
  }
  if (!raw) return { ok: true, data: null };

  try {
    return { ok: true, data: JSON.parse(raw) as T };
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON" };
  }
}
