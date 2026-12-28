/**
 * HTTP security headers applied to every response (see next.config.ts).
 *
 * CSP choice: Atlas uses Cache Components, so most pages ship a static shell
 * prerendered at build time. Per-request nonces cannot be stamped into a
 * prerendered shell, so a nonce policy would either block Next's own inline
 * bootstrap scripts or force every page to render dynamically. This policy is
 * therefore strict on origins rather than nonce-based:
 * - scripts, styles, fonts, images and fetches only from this origin;
 * - 'unsafe-inline' for scripts and styles, needed by Next's inline RSC
 *   payload and by React style attributes;
 * - no plugins (object-src 'none'), no <base> hijack, forms post only here,
 *   and no framing by any other site.
 * Google OAuth is a top-level redirect, and every AI provider call is made
 * server-side, so neither needs to appear in connect-src.
 */

export interface HeaderPair {
  key: string;
  value: string;
}

export function contentSecurityPolicy(opts: { dev: boolean }): string {
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", "'unsafe-inline'", ...(opts.dev ? ["'unsafe-eval'"] : [])],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:"],
    "font-src": ["'self'", "data:"],
    "connect-src": ["'self'", ...(opts.dev ? ["ws:", "wss:"] : [])],
    "media-src": ["'self'"],
    "worker-src": ["'self'", "blob:"],
    "manifest-src": ["'self'"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
    "frame-src": ["'none'"],
  };
  const parts = Object.entries(directives).map(([name, values]) => `${name} ${values.join(" ")}`);
  return parts.join("; ");
}

export function securityHeaders(opts: { dev: boolean }): HeaderPair[] {
  const headers: HeaderPair[] = [
    { key: "Content-Security-Policy", value: contentSecurityPolicy(opts) },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    {
      key: "Permissions-Policy",
      value:
        "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    { key: "X-DNS-Prefetch-Control", value: "off" },
  ];
  // HSTS only over real HTTPS deployments; sending it from localhost is pointless.
  if (!opts.dev) {
    headers.push({ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" });
  }
  return headers;
}
