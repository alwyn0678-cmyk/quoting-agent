import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Marked, type Tokens } from "marked";
import { DOCS, REPO_PUBLIC, pagesFor, repoHrefFor, type DocSlug } from "../src/site.js";
import { docHref, slugify } from "../src/docs.js";

/**
 * Build-time only (vite.config.ts): a project document rendered to the static article of its page
 * (docs/<slug>/). Links follow src/docs.ts docHref (tested): other documents go to their pages, the audit log
 * to the case study's review section, other repository files to GitHub while it is public, else plain text.
 * Headings get GitHub's anchors; tables scroll inside their own box so the page never scrolls sideways.
 */

export interface RenderedDoc {
  slug: DocSlug;
  title: string;
  description: string;
  /** The page's main: the docs nav, the contents and the article. */
  html: string;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const plain = (html: string) =>
  html
    .replace(/<[^>]*>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

export function renderDoc(root: string, slug: DocSlug, base: string, isPublic: boolean = REPO_PUBLIC): RenderedDoc {
  const doc = DOCS.find((d) => d.slug === slug)!;
  const md = readFileSync(join(root, doc.file), "utf8");
  const seen = new Map<string, number>();
  const toc: { id: string; text: string }[] = [];
  let title: string = doc.title;
  const marked = new Marked({
    gfm: true,
    renderer: {
      heading(this: { parser: { parseInline(t: Tokens.Generic[]): string } }, { tokens, depth }: Tokens.Heading) {
        const inner = this.parser.parseInline(tokens);
        const text = plain(inner);
        const slugged = slugify(text);
        const n = seen.get(slugged) ?? 0;
        seen.set(slugged, n + 1);
        const id = n ? `${slugged}-${n}` : slugged;
        if (depth === 1) title = text;
        if (depth === 2) toc.push({ id, text });
        return `<h${depth} id="${id}">${inner}</h${depth}>\n`;
      },
      link(this: { parser: { parseInline(t: Tokens.Generic[]): string } }, { href, tokens }: Tokens.Link) {
        const inner = this.parser.parseInline(tokens);
        const to = docHref(href, doc.file, base, isPublic);
        return to === null ? `<span class="unlinked">${inner}</span>` : `<a href="${esc(to)}">${inner}</a>`;
      },
    },
  });
  let article = (marked.parse(md) as string)
    .replace(/<table>/g, '<div class="table-scroll" tabindex="0" role="region" aria-label="Table, scrolls sideways"><table>')
    .replace(/<\/table>/g, "</table></div>")
    // A code block scrolls sideways on a phone: reachable from the keyboard, like the tables.
    .replace(/<pre>/g, '<pre tabindex="0">');
  article = curlQuotes(article);
  const first = /<p>([\s\S]*?)<\/p>/.exec(article)?.[1] ?? doc.blurb;
  const description = plain(first).replace(/\s+/g, " ").trim().slice(0, 220);
  const pages = pagesFor(base);
  const source = repoHrefFor(isPublic, doc.file);
  const nav = DOCS.map((d) => `<a href="${pages.doc(d.slug)}"${d.slug === slug ? ' aria-current="page"' : ""}>${esc(d.title)}</a>`).join("");
  const contents = curlQuotes(toc.map((t) => `<li><a href="#${t.id}">${esc(t.text)}</a></li>`).join(""));
  const html = [
    `<div class="wrap docs-grid">`,
    `<aside class="docs-side">`,
    `<nav class="docs-nav" aria-label="Documents"><p class="label">Docs</p>${nav}</nav>`,
    contents ? `<details class="docs-toc" open><summary class="label">On this page</summary><ol>${contents}</ol></details>` : "",
    source ? `<a class="docs-source" href="${esc(source)}">${esc(doc.file)} on GitHub</a>` : `<p class="docs-source">${esc(doc.file)}</p>`,
    `</aside>`,
    `<article class="prose">${article}</article>`,
    `</div>`,
  ].join("");
  return { slug, title: `${curlQuotes(title)} — QuoteAgent`, description, html };
}

/**
 * Typographer's quotes in rendered prose: an apostrophe or a closing single quote becomes ’, an opening one ‘, a
 * double quote “ or ” by what precedes it. Tags, inline code and code blocks are left exactly as written.
 */
export function curlQuotes(html: string): string {
  const opens = /[\s(\[{“‘—–]/;
  let prev = " ";
  return html
    .split(/(<pre[\s\S]*?<\/pre>|<code[\s\S]*?<\/code>|<[^>]+>)/)
    .map((part, i) => {
      if (i % 2 === 1) {
        // Inline code reads as a word: a quote straight after it closes.
        if (/^<(code|pre)\b/.test(part)) prev = "x";
        return part;
      }
      let out = "";
      for (const ch of part.replace(/&#39;/g, "'").replace(/&quot;/g, '"')) {
        out += ch === "'" ? (opens.test(prev) ? "‘" : "’") : ch === '"' ? (opens.test(prev) ? "“" : "”") : ch;
        prev = ch;
      }
      return out;
    })
    .join("");
}
