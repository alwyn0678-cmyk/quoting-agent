/**
 * Whether a state-changing POST comes from this site's own pages (login / logout CSRF). Two signals the browser sets and
 * a page cannot forge: Sec-Fetch-Site, when present, must be "same-origin"; Origin, when present, must name the host the
 * request reached (x-forwarded-host behind a proxy). At least one must prove it — a request with neither is refused.
 */
export function sameOriginPost(headers: Headers): boolean {
  const site = headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return false;
  const origin = headers.get("origin");
  if (origin !== null) {
    const host = headers.get("x-forwarded-host") ?? headers.get("host");
    try {
      return host !== null && new URL(origin).host === host;
    } catch {
      return false;
    }
  }
  return site === "same-origin";
}
