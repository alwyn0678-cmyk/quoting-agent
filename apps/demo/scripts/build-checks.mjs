// Rules the post-build check (check-build.mjs) applies to the built site; pure, so a test can prove them on
// fixtures (scripts/demo-site.test.ts at the repository root).

/** XML namespace names: identifiers that look like URLs, never fetched. */
export const NAMESPACES = new Set([
  "http://www.w3.org/2000/svg",
  "http://www.w3.org/1999/xlink",
  "http://www.w3.org/1998/Math/MathML",
  "http://www.w3.org/XML/1998/namespace",
  "http://www.w3.org/1999/xhtml",
  "http://www.w3.org/2000/xmlns/",
]);

const ABSOLUTE = /^(?:(?:https?|wss?):)?\/\//i;
const remote = (url) => ABSOLUTE.test(url.trim()) && !NAMESPACES.has(url.trim());

/**
 * Every place a built file would load something from another origin: a `src`, `srcset`, `poster` or `data`
 * attribute (or the same property set in script); a `<link>` of any kind but a canonical or alternate link;
 * a CSS `url()` or `@import`; `fetch`, dynamic `import`, `new URL`, workers, sockets, event sources and
 * beacons; and any use of XMLHttpRequest. Links people follow (`<a href>`), the og:/twitter: meta tags (read
 * by link previews, not by the page) and namespace names are not loads.
 * @param {string} name  the file's path, for the message
 * @param {string} text  its contents
 * @returns {string[]}   one line per remote load
 */
export function remoteLoads(name, text) {
  const out = [];
  const flag = (kind, url) => out.push(`${name}: ${kind} ${url}`);
  for (const m of text.matchAll(/\b(src|poster|data)\s*=\s*(["'`]?)([^"'`\s>]+)/gi)) if (remote(m[3])) flag(m[1], m[3]);
  for (const m of text.matchAll(/\bsrcset\s*=\s*(["'`])([^"'`]*)\1/gi)) {
    for (const candidate of m[2].split(",")) {
      const url = candidate.trim().split(/\s+/)[0] ?? "";
      if (remote(url)) flag("srcset", url);
    }
  }
  for (const m of text.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    const rel = /\brel\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1]?.toLowerCase() ?? "";
    const href = /\bhref\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1] ?? "";
    if (remote(href) && rel !== "canonical" && rel !== "alternate") flag(`<link rel=${rel || "?"}>`, href);
  }
  for (const m of text.matchAll(/url\(\s*(["']?)([^"')\s]+)/gi)) if (remote(m[2])) flag("url()", m[2]);
  for (const m of text.matchAll(/@import\s+(["'])([^"']+)\1/gi)) if (remote(m[2])) flag("@import", m[2]);
  for (const m of text.matchAll(/\b(fetch|import|importScripts|sendBeacon|EventSource|WebSocket|Worker|SharedWorker)\s*\(\s*(["'`])([^"'`]*)/g)) if (remote(m[3])) flag(`${m[1]}()`, m[3]);
  for (const m of text.matchAll(/\bnew\s+URL\s*\(\s*(["'`])([^"'`]*)/g)) if (remote(m[2])) flag("new URL()", m[2]);
  if (/\bXMLHttpRequest\b/.test(text)) flag("XMLHttpRequest", "(any use)");
  return out;
}
