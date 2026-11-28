import { defineConfig } from "vite";

// A GitHub Pages project page is served from /<repo>/ (https://<owner>.github.io/quoting-agent/).
// Two pages: the recorded runs (index.html) and the rate-import walkthrough (rate-import/index.html).
export default defineConfig({
  base: "/quoting-agent/",
  build: {
    target: "es2022",
    sourcemap: false,
    rollupOptions: { input: { main: "index.html", rateImport: "rate-import/index.html" } },
  },
});
