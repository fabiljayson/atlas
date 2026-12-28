import { test } from "node:test";
import assert from "node:assert/strict";
import { contentSecurityPolicy, securityHeaders } from "../src/lib/securityHeaders";

function directives(csp: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const part of csp.split(";").map((p) => p.trim()).filter(Boolean)) {
    const [name, ...values] = part.split(/\s+/);
    map.set(name, values);
  }
  return map;
}

test("production headers include every launch header", () => {
  const headers = new Map(securityHeaders({ dev: false }).map((h) => [h.key, h.value]));
  assert.equal(headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(headers.get("X-Frame-Options"), "DENY");
  assert.equal(headers.get("Referrer-Policy"), "strict-origin-when-cross-origin");
  assert.match(headers.get("Permissions-Policy") ?? "", /camera=\(\)/);
  assert.match(headers.get("Strict-Transport-Security") ?? "", /max-age=63072000; includeSubDomains/);
  assert.ok(headers.get("Content-Security-Policy"));
});

test("production CSP locks origins, framing, plugins and forms", () => {
  const d = directives(contentSecurityPolicy({ dev: false }));
  assert.deepEqual(d.get("default-src"), ["'self'"]);
  assert.deepEqual(d.get("frame-ancestors"), ["'none'"]);
  assert.deepEqual(d.get("object-src"), ["'none'"]);
  assert.deepEqual(d.get("base-uri"), ["'self'"]);
  assert.deepEqual(d.get("form-action"), ["'self'"]);
  assert.deepEqual(d.get("connect-src"), ["'self'"]);
  assert.ok(!d.get("script-src")?.includes("'unsafe-eval'"), "no eval in production");
  // No third-party script hosts: AI providers and Google token calls are server-side.
  for (const v of d.get("script-src") ?? []) assert.ok(!v.startsWith("http"), `unexpected host ${v}`);
});

test("development relaxes only what the dev server needs and skips HSTS", () => {
  const dev = securityHeaders({ dev: true });
  assert.ok(!dev.some((h) => h.key === "Strict-Transport-Security"));
  const d = directives(contentSecurityPolicy({ dev: true }));
  assert.ok(d.get("script-src")?.includes("'unsafe-eval'"));
  assert.ok(d.get("connect-src")?.includes("ws:"));
});
