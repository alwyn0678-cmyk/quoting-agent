import { fileURLToPath } from "node:url";

// This app is a self-contained package (folders, not workspaces) with its own lockfile.
// Pin Turbopack's root to this dir so it doesn't infer the monorepo root from the parent lockfile.
const root = fileURLToPath(new URL(".", import.meta.url));

// Baseline response headers for every route (P1a close-out C4). The CSP deliberately has no
// script-src/style-src: locking scripts down needs per-request nonces from the proxy (Next's CSP
// guide) — out of scope here. These directives need no nonce: no framing (clickjacking), no <base>
// hijack, no plugins, forms post only to this origin (server actions included).
const SECURITY_HEADERS = [
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  turbopack: { root },
  // The dashboard page imports the already-proven lib at apps/web/src/lib (inside this app dir).
  // That lib's ONLY cross-package import is type-only (`import type { RateQuote }` from
  // packages/agents) — erased at build time, so no bundler (Turbopack or webpack) ever resolves
  // outside this app. externalDir is kept as a safety margin for that type-only resolution.
  experimental: { externalDir: true },
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
};

export default nextConfig;
