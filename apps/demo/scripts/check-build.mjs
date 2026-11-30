// Post-build check (runs as part of `npm run build`): the built site loads nothing from another origin, only its own WOFF2 fonts within the
// font budget, stays within the JavaScript budget, ships its share card, keeps every page under its base path, leaks no private data,
// and (while the repository is private) links nowhere on github.com. A failure fails the build.
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join, relative, resolve, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { offBaseRefs, privacyLeaks, remoteLoads, repoMentions } from "./build-checks.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST = resolve(HERE, "../dist");
const KB = 1024;
/** Fonts: Geist (variable) and Newsreader's 72 pt display cut (regular and italic, scripts/fonts.ts), Latin
 *  subset (Product-real, 2026-11-29). */
export const FONT_BUDGET = 90 * KB;
/** JavaScript, gzip level 9, every chunk: 94,540 bytes before the Instrument redesign. Ceiling 107,000 bytes: the
 *  light rebuild, 2026-11-29 (it ships about 102,300; the control tower's 115,020 allowance is withdrawn). A hard
 *  fail above it. */
export const JS_BASELINE = 94_540;
export const JS_BUDGET = 107_000;
/** Each font family's licence, shipped beside the fonts (vite.config.ts writes them from the font packages). */
export const FONT_LICENCE_FILES = ["fonts/OFL-Newsreader.txt", "fonts/OFL-Geist.txt"];
/** The pages every build must hold. */
export const PAGES = ["index.html", "runs/index.html", "rate-import/index.html", "docs/case-study/index.html", "docs/architecture/index.html", "docs/evals/index.html", "docs/assumptions/index.html"];

const FONT_EXT = new Set([".woff2", ".woff", ".ttf", ".otf", ".eot"]);
const IMAGE_EXT = new Set([".webp", ".avif", ".png", ".jpg", ".jpeg", ".svg"]);
const TEXT_EXT = new Set([".html", ".js", ".css", ".json", ".svg", ".txt", ".xml", ".map"]);

const BASE = process.env.DEMO_BASE ?? "/quoting-agent/";
const REPO_PUBLIC = /export const REPO_PUBLIC = (true|false);/.exec(readFileSync(resolve(HERE, "../src/site.ts"), "utf8"))?.[1] === "true";

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

const everything = files(DIST);
const all = everything.filter((f) => !relative(DIST, f).startsWith("data/"));
const problems = [];

for (const page of PAGES) if (!existsSync(join(DIST, page))) problems.push(`missing page ${page}`);

// 1. Fonts: only WOFF2, only self-hosted, within budget.
const fonts = all.filter((f) => FONT_EXT.has(extname(f)));
for (const f of fonts) if (extname(f) !== ".woff2") problems.push(`font that is not WOFF2: ${relative(DIST, f)}`);
const fontBytes = fonts.reduce((n, f) => n + statSync(f).size, 0);
if (fonts.length === 0) problems.push("no font files in the build");
if (fontBytes > FONT_BUDGET) problems.push(`fonts are ${fontBytes} bytes, over the ${FONT_BUDGET}-byte budget`);
// The fonts' licence travels with them: each family's full OFL text.
for (const f of FONT_LICENCE_FILES) {
  const path = join(DIST, f);
  if (!existsSync(path)) problems.push(`missing font licence ${f}`);
  else if (!/SIL OPEN FONT LICENSE Version 1\.1/.test(readFileSync(path, "utf8"))) problems.push(`${f} is not the OFL 1.1 text`);
}

// Every font the CSS references is one of those files; nothing is fetched from another origin.
for (const f of all.filter((x) => [".css", ".html", ".js"].includes(extname(x)))) {
  const text = readFileSync(f, "utf8");
  for (const m of text.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) {
    const url = m[1];
    if (url.startsWith("data:")) continue;
    const ext = extname(url.split(/[?#]/)[0]);
    if (!FONT_EXT.has(ext)) continue;
    if (/^(https?:)?\/\//.test(url)) problems.push(`${relative(DIST, f)} loads a font from another origin: ${url}`);
    else if (ext !== ".woff2") problems.push(`${relative(DIST, f)} references a non-WOFF2 font: ${url}`);
    else if (!existsSync(join(DIST, "assets", url.split("/").pop())) && !existsSync(resolve(dirname(f), url))) problems.push(`${relative(DIST, f)} references a missing font: ${url}`);
  }
  if (/fonts\.(googleapis|gstatic)\.com/.test(text)) problems.push(`${relative(DIST, f)} references Google Fonts`);
  // Nothing at all is loaded from another origin: scripts, styles, preloads, images, frames, fetches, imports,
  // sockets, beacons, XMLHttpRequest (build-checks.mjs; its rule is proven on fixtures in scripts/demo-site.test.ts).
  problems.push(...remoteLoads(relative(DIST, f), text).map((p) => `loads from another origin: ${p}`));
  // Every page's own references are under the base it was built for.
  if ([".html", ".css"].includes(extname(f))) problems.push(...offBaseRefs(relative(DIST, f), text, BASE));
}

// 2. Privacy: no real email address and no forbidden string in any text file of the build, data included.
for (const f of everything.filter((x) => TEXT_EXT.has(extname(x)))) problems.push(...privacyLeaks(relative(DIST, f), readFileSync(f, "utf8")));
// While the repository is private, nothing on the site names it. (The font licences name the fonts' own
// repositories, as their copyright lines must; they are not this one.)
if (!REPO_PUBLIC)
  for (const f of everything.filter((x) => TEXT_EXT.has(extname(x)) && !FONT_LICENCE_FILES.includes(relative(DIST, x))))
    problems.push(...repoMentions(relative(DIST, f), readFileSync(f, "utf8")).map((p) => `repository named while private: ${p}`));

// 3. JavaScript budget (gzip).
const js = all.filter((f) => extname(f) === ".js");
const jsGzip = js.reduce((n, f) => n + gzipSync(readFileSync(f), { level: 9 }).length, 0);
if (jsGzip > JS_BUDGET) problems.push(`JavaScript is ${jsGzip} bytes gzipped, over the ${JS_BUDGET}-byte ceiling`);

// 4. The share card: og.png, a 1200 × 630 PNG, named by every page's og:image and twitter:image.
const og = join(DIST, "og.png");
let ogSize = null;
if (!existsSync(og)) problems.push("og.png is missing");
else {
  const png = readFileSync(og);
  if (png.readUInt32BE(0) !== 0x89504e47 || png.toString("ascii", 12, 16) !== "IHDR") problems.push("og.png is not a PNG");
  else ogSize = { width: png.readUInt32BE(16), height: png.readUInt32BE(20), bytes: png.length };
  if (ogSize && (ogSize.width !== 1200 || ogSize.height !== 630)) problems.push(`og.png is ${ogSize.width} × ${ogSize.height}, not 1200 × 630`);
}
for (const page of PAGES.filter((p) => existsSync(join(DIST, p)))) {
  const html = readFileSync(join(DIST, page), "utf8");
  for (const key of ['property="og:image"', 'name="twitter:image"', 'property="og:image:width" content="1200"', 'property="og:image:height" content="630"', 'name="twitter:card" content="summary_large_image"']) {
    if (!html.includes(key)) problems.push(`${page} has no <meta ${key}>`);
  }
  const src = /property="og:image" content="([^"]+)"/.exec(html)?.[1] ?? "";
  if (!/^https:\/\/.+\/og\.png$/.test(src)) problems.push(`${page}: og:image is not an absolute URL of og.png (${src})`);
}
// The documents: rendered; the audit log is never a page here, only the file on GitHub (while public).
for (const page of PAGES.filter((p) => p.startsWith("docs/") && existsSync(join(DIST, p)))) {
  const html = readFileSync(join(DIST, page), "utf8");
  if (!html.includes('<article class="prose">')) problems.push(`${page} has no rendered article`);
  for (const m of html.matchAll(/href="([^"]*AUDIT_LOG[^"]*)"/gi)) if (!REPO_PUBLIC || !m[1].startsWith("https://github.com/")) problems.push(`${page} links the audit log off GitHub: ${m[1]}`);
}
// The home page’s og:description is built from the hero trace (vite.config.ts): present, and stating its figures.
{
  const home = readFileSync(join(DIST, "index.html"), "utf8");
  const d = /property="og:description" content="([^"]+)"/.exec(home)?.[1] ?? "";
  if (!/demands EUR [\d.,]+; code quotes EUR [\d.,]+/.test(d)) problems.push(`index.html: og:description is not the hero trace’s (${d.slice(0, 80)})`);
}
if (everything.some((f) => /audit/i.test(relative(DIST, f)))) problems.push("the audit log is in the build");

const images = everything.filter((f) => IMAGE_EXT.has(extname(f)) && !f.endsWith("og.png"));
const imageBytes = images.reduce((n, f) => n + statSync(f).size, 0);

if (problems.length > 0) {
  console.error(`check-build: ${problems.length} problem(s):\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(
  `check-build (base ${BASE}, repository ${REPO_PUBLIC ? "public" : "private"}): ${PAGES.length} pages; ${fonts.length} WOFF2 fonts, ${fontBytes} bytes (budget ${FONT_BUDGET}); JavaScript ${jsGzip} bytes gzipped (budget ${JS_BUDGET}, +${jsGzip - JS_BASELINE} over the pre-redesign ${JS_BASELINE}); images ${images.length} files, ${imageBytes} bytes; og.png ${ogSize.width} × ${ogSize.height}, ${ogSize.bytes} bytes; privacy scan clean`,
);
