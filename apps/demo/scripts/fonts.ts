import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import subsetFont from "subset-font";

/**
 * Build-time only: the display serif, Newsreader, as its 72 pt optical size at weight 400. Fontsource ships
 * Newsreader static at the 16 pt size; its variable files carry the optical-size axis but are 130–150 KB each.
 * This pins both axes of the variable Latin files (@fontsource-variable/newsreader) with HarfBuzz
 * (subset-font), keeping every code point of the Latin subset: about 21 KB a style as WOFF2. vite.config.ts
 * writes the WOFF2 files the stylesheet loads; the share card (scripts/og.ts) renders with the TrueType.
 * An OFL 1.1 Modified Version (Newsreader declares no Reserved Font Name); see NOTICE.
 */

const require = createRequire(import.meta.url);

export type DisplayStyle = "normal" | "italic";
export const DISPLAY_STYLES: readonly DisplayStyle[] = ["normal", "italic"];
export const DISPLAY_AXES = { opsz: 72, wght: 400 } as const;

/** Fontsource's Latin unicode-range, as code-point ranges (the same range the stylesheet declares). */
const LATIN: readonly [number, number][] = [
  [0x0000, 0x00ff],
  [0x0131, 0x0131],
  [0x0152, 0x0153],
  [0x02bb, 0x02bc],
  [0x02c6, 0x02c6],
  [0x02da, 0x02da],
  [0x02dc, 0x02dc],
  [0x0304, 0x0304],
  [0x0308, 0x0308],
  [0x0329, 0x0329],
  [0x2000, 0x206f],
  [0x20ac, 0x20ac],
  [0x2122, 0x2122],
  [0x2191, 0x2191],
  [0x2193, 0x2193],
  [0x2212, 0x2212],
  [0x2215, 0x2215],
  [0xfeff, 0xfeff],
  [0xfffd, 0xfffd],
];
const LATIN_TEXT = LATIN.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => String.fromCodePoint(a + i))).join("");

/** Newsreader at 72 pt, weight 400, Latin only: WOFF2 for the site, TrueType for the share card. */
export async function displayFont(style: DisplayStyle, format: "woff2" | "truetype"): Promise<Uint8Array> {
  const src = readFileSync(require.resolve(`@fontsource-variable/newsreader/files/newsreader-latin-opsz-${style}.woff2`));
  return new Uint8Array(await subsetFont(src, LATIN_TEXT, { targetFormat: format, variationAxes: DISPLAY_AXES }));
}

/** The file name the stylesheet loads for a style (under the @display-font alias). */
export const displayFile = (style: DisplayStyle) => `newsreader-display-${style}.woff2`;

/** Writes both WOFF2 files into `dir` (vite.config.ts points the @display-font alias there). */
export async function writeDisplayFonts(dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true });
  for (const style of DISPLAY_STYLES) writeFileSync(join(dir, displayFile(style)), await displayFont(style, "woff2"));
}
