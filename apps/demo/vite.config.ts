import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type HtmlTagDescriptor, type Plugin } from "vite";
import type { DemoTrace } from "./src/data/types.js";
import { DOCS, HERO_EXAMPLE, siteUrlFor, type DocSlug } from "./src/site.js";
import { SHARE_SIZE, shareAlt, shareCard, shareDescription } from "./src/share.js";
import { shareCardPng } from "./scripts/og.js";
import { renderDoc } from "./scripts/docs.js";
import { FONT_LICENCES, licenceText, writeDisplayFonts } from "./scripts/fonts.js";

const DATA = fileURLToPath(new URL("./public/data", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
// A GitHub Pages project page is served from /<repo>/ (https://<owner>.github.io/quoting-agent/); a host that
// serves the site at its root (Vercel) builds with DEMO_BASE=/ . The pages: home (index.html), the recorded
// runs (runs/), the rate-import walkthrough (rate-import/) and the project documents (docs/<slug>/).
const BASE = process.env.DEMO_BASE ?? "/quoting-agent/";
if (!/^\/([\w.-]+\/)*$/.test(BASE)) throw new Error(`DEMO_BASE must be "/" or "/path/" (got "${BASE}")`);
/** Where the site is served, for og:url and og:image (absolute URLs): see siteUrlFor. */
const SITE_URL = siteUrlFor(BASE, process.env);

/** Where the display serif is written (scripts/fonts.ts): Newsreader pinned at its 72 pt size, weight 400. */
const DISPLAY_FONTS = fileURLToPath(new URL("./node_modules/.cache/display-font", import.meta.url));

/** The display serif's two WOFF2 files, written before anything resolves the stylesheet's @display-font/ URLs;
 *  and, in the site's build, each font family's OFL text beside the fonts (dist/fonts/OFL-*.txt). */
function displayFonts(): Plugin {
  let ssr = false;
  return {
    name: "quoteagent-display-font",
    async config(_c, env) {
      ssr = !!env.isSsrBuild;
      await writeDisplayFonts(DISPLAY_FONTS);
      return { resolve: { alias: { "@display-font": DISPLAY_FONTS } } };
    },
    generateBundle() {
      if (ssr) return;
      for (const l of FONT_LICENCES) this.emitFile({ type: "asset", fileName: l.file, source: licenceText(l.from) });
    },
  };
}

/** Preload the faces a page sets above the fold, so they are fetched with the HTML instead of after the
 *  stylesheet: the text face and the serif everywhere, and the serif's italic except on the documents (their
 *  titles are plain). */
function preloadFonts(): Plugin {
  let base = "/";
  return {
    name: "quoteagent-preload-fonts",
    apply: "build",
    configResolved(c) {
      base = c.base;
    },
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        const files = Object.keys(ctx.bundle ?? {});
        const want = [/geist-latin-wght-normal-[\w-]+\.woff2$/, /newsreader-display-normal-[\w-]+\.woff2$/, ...(ctx.path.startsWith("/docs/") ? [] : [/newsreader-display-italic-[\w-]+\.woff2$/])];
        return want
          .map((re) => files.find((f) => re.test(f)))
          .filter((f): f is string => !!f)
          .map((f): HtmlTagDescriptor => ({ tag: "link", attrs: { rel: "preload", href: `${base}${f}`, as: "font", type: "font/woff2", crossorigin: "" }, injectTo: "head-prepend" }));
      },
    },
  };
}

/** The share card: og.png rendered at build time from the exported hero trace, and its og:/twitter: tags. */
function shareCardImage(): Plugin {
  const trace = JSON.parse(readFileSync(`${DATA}/traces/${HERO_EXAMPLE}.json`, "utf8")) as DemoTrace;
  const card = shareCard(trace);
  if (!card) throw new Error(`share card: ${HERO_EXAMPLE} cannot be shown`);
  const image = new URL("og.png", SITE_URL).href;
  const meta = (attr: "property" | "name", key: string, content: string): HtmlTagDescriptor => ({ tag: "meta", attrs: { [attr]: key, content }, injectTo: "head" });
  return {
    name: "quoteagent-share-card",
    // The site's build only (not the render smoke test's server build).
    apply: (_config, env) => env.command === "build" && !env.isSsrBuild,
    async generateBundle() {
      this.emitFile({ type: "asset", fileName: "og.png", source: await shareCardPng(DATA) });
    },
    transformIndexHtml(_html, ctx) {
      const page = new URL(ctx.path.replace(/index\.html$/, "").replace(/^\//, ""), SITE_URL).href;
      return [
        // The home page’s description states the hero run’s figures: built from the trace, like the card.
        ...(ctx.path === "/index.html" ? [meta("property", "og:description", shareDescription(card))] : []),
        meta("property", "og:url", page),
        meta("property", "og:image", image),
        meta("property", "og:image:type", "image/png"),
        meta("property", "og:image:width", String(SHARE_SIZE.width)),
        meta("property", "og:image:height", String(SHARE_SIZE.height)),
        meta("property", "og:image:alt", shareAlt(card)),
        meta("name", "twitter:card", "summary_large_image"),
        meta("name", "twitter:image", image),
        meta("name", "twitter:image:alt", shareAlt(card)),
      ];
    },
  };
}

/** The project documents: each docs/<slug>/index.html gets its article, rendered from the Markdown at build time. */
function docsPages(): Plugin {
  let base = "/";
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  return {
    name: "quoteagent-docs",
    configResolved(c) {
      base = c.base;
    },
    transformIndexHtml: {
      order: "pre",
      handler(html, ctx) {
        const slug = /\/docs\/([\w-]+)\/index\.html$/.exec(ctx.path)?.[1] as DocSlug | undefined;
        if (!slug || !DOCS.some((d) => d.slug === slug)) return html;
        const d = renderDoc(REPO_ROOT, slug, base);
        return html.replaceAll("<!--doc-title-->", esc(d.title)).replaceAll("<!--doc-description-->", esc(d.description)).replace("<!--doc-body-->", d.html);
      },
    },
  };
}

export default defineConfig({
  base: BASE,
  plugins: [displayFonts(), docsPages(), preloadFonts(), shareCardImage()],
  build: {
    target: "es2022",
    sourcemap: false,
    rollupOptions: {
      input: {
        main: "index.html",
        runs: "runs/index.html",
        rateImport: "rate-import/index.html",
        ...Object.fromEntries(DOCS.map((d) => [`docs-${d.slug}`, `docs/${d.slug}/index.html`])),
      },
    },
  },
});
