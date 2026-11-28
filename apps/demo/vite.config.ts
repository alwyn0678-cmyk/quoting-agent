import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type HtmlTagDescriptor, type Plugin } from "vite";
import type { DemoTrace } from "./src/data/types.js";
import { HERO_EXAMPLE } from "./src/site.js";
import { SHARE_SIZE, shareAlt, shareCard } from "./src/share.js";
import { shareCardPng } from "./scripts/og.js";

const DATA = fileURLToPath(new URL("./public/data", import.meta.url));
/** Where GitHub Pages serves the project page; share cards need an absolute image URL. */
const SITE_URL = process.env.DEMO_SITE_URL ?? "https://alwyn0678-cmyk.github.io/quoting-agent/";

/** Preload the text face on every page, so it is fetched with the HTML instead of after the stylesheet. */
function preloadTextFont(): Plugin {
  let base = "/";
  return {
    name: "quoteagent-preload-font",
    apply: "build",
    configResolved(c) {
      base = c.base;
    },
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        const font = Object.keys(ctx.bundle ?? {}).find((f) => /instrument-sans-latin-wght-normal-[\w-]+\.woff2$/.test(f));
        if (!font) return [];
        return [{ tag: "link", attrs: { rel: "preload", href: `${base}${font}`, as: "font", type: "font/woff2", crossorigin: "" }, injectTo: "head-prepend" }];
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

// A GitHub Pages project page is served from /<repo>/ (https://<owner>.github.io/quoting-agent/); a host that
// serves the site at its root (Vercel) builds with DEMO_BASE=/ . Two pages: the recorded runs (index.html) and
// the rate-import walkthrough (rate-import/index.html).
const BASE = process.env.DEMO_BASE ?? "/quoting-agent/";
if (!/^\/([\w.-]+\/)*$/.test(BASE)) throw new Error(`DEMO_BASE must be "/" or "/path/" (got "${BASE}")`);

export default defineConfig({
  base: BASE,
  plugins: [preloadTextFont(), shareCardImage()],
  build: {
    target: "es2022",
    sourcemap: false,
    rollupOptions: { input: { main: "index.html", rateImport: "rate-import/index.html" } },
  },
});
