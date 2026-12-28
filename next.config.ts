import type { NextConfig } from "next";
import { securityHeaders } from "./src/lib/securityHeaders";

const isDev = process.env.NODE_ENV !== "production";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // Keep native/WASM database drivers out of the bundle.
  serverExternalPackages: ["pg", "@electric-sql/pglite"],
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders({ dev: isDev }) }];
  },
};

export default nextConfig;
