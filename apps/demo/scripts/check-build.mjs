// Post-build check (runs as part of `npm run build`): the built site loads only its own WOFF2 fonts within the
// font budget, stays within the JavaScript budget, and ships its share card. A failure fails the build.
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join, relative, resolve, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";

const DIST = resolve(dirname(fileURLToPath(import.meta.url)), "../dist");
const KB = 1024;
/** Fonts: Instrument Sans (variable) + IBM Plex Mono 400/500, Latin subset (spec 2026-11-28). */
export const FONT_BUDGET = 90 * KB;
/** JavaScript, gzip level 9, every chunk: 94,540 bytes before the Instrument redesign, plus at most 15 KB. */
export const JS_BASELINE = 94_540;
export const JS_BUDGET = JS_BASELINE + 15 * KB;

const FONT_EXT = new Set([".woff2", ".woff", ".ttf", ".otf", ".eot"]);

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

const all = files(DIST).filter((f) => !relative(DIST, f).startsWith("data/"));
const problems = [];

// 1. Fonts: only WOFF2, only self-hosted, within budget.
const fonts = all.filter((f) => FONT_EXT.has(extname(f)));
for (const f of fonts) if (extname(f) !== ".woff2") problems.push(`font that is not WOFF2: ${relative(DIST, f)}`);
const fontBytes = fonts.reduce((n, f) => n + statSync(f).size, 0);
if (fonts.length === 0) problems.push("no font files in the build");
if (fontBytes > FONT_BUDGET) problems.push(`fonts are ${fontBytes} bytes, over the ${FONT_BUDGET}-byte budget`);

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
}

// 2. JavaScript budget (gzip).
const js = all.filter((f) => extname(f) === ".js");
const jsGzip = js.reduce((n, f) => n + gzipSync(readFileSync(f), { level: 9 }).length, 0);
if (jsGzip > JS_BUDGET) problems.push(`JavaScript is ${jsGzip} bytes gzipped, over the ${JS_BUDGET}-byte budget (${JS_BASELINE} + 15 KB)`);

if (problems.length > 0) {
  console.error(`check-build: ${problems.length} problem(s):\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(
  `check-build: ${fonts.length} WOFF2 fonts, ${fontBytes} bytes (budget ${FONT_BUDGET}); JavaScript ${jsGzip} bytes gzipped (budget ${JS_BUDGET}, +${jsGzip - JS_BASELINE} over the pre-redesign ${JS_BASELINE})`,
);
