import { defineConfig } from "vite";

// A GitHub Pages project page is served from /<repo>/ (https://<owner>.github.io/quoting-agent/).
export default defineConfig({
  base: "/quoting-agent/",
  build: { target: "es2022", sourcemap: false },
});
