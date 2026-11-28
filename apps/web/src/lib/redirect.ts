/**
 * Redirects for the auth route handlers. Never built from request.url: Next normalises 127.0.0.1 to
 * localhost there, and behind a reverse proxy it is the internal host — either way an absolute redirect
 * sends the browser to a host without its session cookie. A relative Location (RFC 7231 §7.1.2) is
 * resolved by the browser against the host it is actually on.
 */

/** Only same-origin RELATIVE paths ("/", "/usage", …). Rejects "//evil", "/\evil", "@evil", absolute URLs
 *  etc. — any of those after the origin is an open redirect (codex Gate-4 P2). */
const SAME_ORIGIN_PATH = /^\/($|[^/\\])/;

/** The post-login destination: `next` when it is a same-origin path, else "/". */
export function safeNextPath(next: string | null): string {
  return next !== null && SAME_ORIGIN_PATH.test(next) ? next : "/";
}

/** A redirect to a same-origin path, as a bare `Location: /path`. Throws on anything else (fail closed). */
export function relativeRedirect(path: string, status: 303 | 307 = 307): Response {
  if (!SAME_ORIGIN_PATH.test(path)) throw new Error(`relativeRedirect: '${path}' is not a same-origin path`);
  return new Response(null, { status, headers: { Location: path } });
}
