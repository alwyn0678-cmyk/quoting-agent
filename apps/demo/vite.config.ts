import { defineConfig, type Plugin } from "vite";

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

// A GitHub Pages project page is served from /<repo>/ (https://<owner>.github.io/quoting-agent/).
// Two pages: the recorded runs (index.html) and the rate-import walkthrough (rate-import/index.html).
export default defineConfig({
  base: "/quoting-agent/",
  plugins: [preloadTextFont()],
  build: {
    target: "es2022",
    sourcemap: false,
    rollupOptions: { input: { main: "index.html", rateImport: "rate-import/index.html" } },
  },
});
