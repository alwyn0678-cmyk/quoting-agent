import { DOCS, pagesFor, repoHrefFor } from "./site.js";

/**
 * The project documents on the site (docs/<slug>/, rendered at build time by scripts/docs.ts): where a link
 * in a document goes. Pure, so the rule is tested on its own (scripts/demo-site.test.ts).
 *   - another rendered document → its page on the site (with the anchor);
 *   - the audit log (never rendered: it names infrastructure) → the case study's review section;
 *   - any other repository file → the file on GitHub while the repository is public, else plain text (null);
 *   - a github.com URL → kept while the repository is public, else plain text; any other URL or #anchor → kept.
 */
export function docHref(target: string, fromFile: string, base: string, isPublic: boolean): string | null {
  const t = target.trim();
  if (t.startsWith("#") || /^mailto:/i.test(t)) return t;
  if (/^[a-z][a-z0-9+.-]*:/i.test(t)) {
    let host = "";
    try {
      host = new URL(t).hostname.toLowerCase();
    } catch {
      return null;
    }
    return host === "github.com" || host.endsWith(".github.com") ? (isPublic ? t : null) : t;
  }
  const [rawPath = "", anchor = ""] = t.split("#");
  const path = resolvePath(fromFile, decodeURIComponent(rawPath));
  if (path === null) return null;
  const pages = pagesFor(base);
  if (path === "docs/AUDIT_LOG.md") return pages.auditLog;
  const doc = DOCS.find((d) => d.file === path);
  if (doc) return pages.doc(doc.slug, anchor);
  const file = repoHrefFor(isPublic, path);
  return file ? `${file}${anchor ? `#${anchor}` : ""}` : null;
}

/** A repository path from a link relative to `fromFile` ("research/x.md" in docs/A.md → "docs/research/x.md"). */
export function resolvePath(fromFile: string, rel: string): string | null {
  const parts = rel.startsWith("/") ? [] : fromFile.split("/").slice(0, -1);
  for (const seg of rel.replace(/^\//, "").split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.length ? parts.join("/") : null;
}

/** A heading's anchor, as GitHub makes it: lower case, punctuation dropped, spaces to hyphens. */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/<[^>]*>/g, "")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s/g, "-");
}

/** Every inline Markdown link in a text (images excluded): its label and target. */
export function markdownLinks(md: string): { text: string; target: string }[] {
  return [...md.matchAll(/(?<!!)\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((m) => ({ text: m[1]!, target: m[2]! }));
}
