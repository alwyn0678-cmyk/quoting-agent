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
 *
 * An OFL 1.1 Modified Version (Newsreader declares no Reserved Font Name; see NOTICE). The subset keeps the name
 * records the licence travels in (copyright, version, licence and its URL, name IDs 0–6, 13, 14; the packaged font
 * has no ID 13, so the instance states the OFL there in the standard words), and it is named for what it is:
 * family "Newsreader Display", the name the stylesheet and the share card use.
 */

const require = createRequire(import.meta.url);
// fontverter (WOFF2 in and out) ships typings that are not a module: its one call, typed here.
const fontverter = require("fontverter") as { convert(buf: Buffer, to: "truetype" | "woff2", from?: "truetype" | "woff2"): Promise<Buffer> };

export type DisplayStyle = "normal" | "italic";
export const DISPLAY_STYLES: readonly DisplayStyle[] = ["normal", "italic"];
export const DISPLAY_AXES = { opsz: 72, wght: 400 } as const;
/** The instance's family name, in its name table (and the family the share card asks the renderer for). */
export const DISPLAY_FAMILY = "Newsreader Display";
/** Name records kept from the source: copyright, family, subfamily, unique id, full name, version, PostScript
 *  name, licence description and licence URL. */
export const KEPT_NAME_IDS = [0, 1, 2, 3, 4, 5, 6, 13, 14];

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

// --- The name table ----------------------------------------------------------------------------------------

interface NameRecord {
  platform: number;
  encoding: number;
  language: number;
  id: number;
  text: string;
}

/** A TrueType/OpenType font's tables: tag → bytes, in directory order. */
function tables(sfnt: Uint8Array): { flavor: number; list: { tag: string; data: Uint8Array }[] } {
  const v = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength);
  const n = v.getUint16(4);
  const list = Array.from({ length: n }, (_, i) => {
    const at = 12 + i * 16;
    const tag = String.fromCharCode(...sfnt.subarray(at, at + 4));
    const offset = v.getUint32(at + 8);
    return { tag, data: sfnt.subarray(offset, offset + v.getUint32(at + 12)) };
  });
  return { flavor: v.getUint32(0), list };
}

/** Unicode and Windows records are UTF-16BE; Macintosh (Roman) records are one byte a character. */
const wide = (platform: number) => platform === 0 || platform === 3;

/** Every record of a font's name table. */
export function nameRecords(sfnt: Uint8Array): NameRecord[] {
  const name = tables(sfnt).list.find((t) => t.tag === "name")?.data;
  if (!name) throw new Error("font has no name table");
  const v = new DataView(name.buffer, name.byteOffset, name.byteLength);
  const count = v.getUint16(2);
  const storage = v.getUint16(4);
  return Array.from({ length: count }, (_, i) => {
    const r = 6 + i * 12;
    const [platform, encoding, language, id, length, offset] = [0, 2, 4, 6, 8, 10].map((o) => v.getUint16(r + o)) as [number, number, number, number, number, number];
    const bytes = name.subarray(storage + offset, storage + offset + length);
    const text = wide(platform) ? String.fromCharCode(...Array.from({ length: length / 2 }, (_, k) => (bytes[2 * k]! << 8) | bytes[2 * k + 1]!)) : String.fromCharCode(...bytes);
    return { platform, encoding, language, id, text };
  });
}

/** The family a renderer matches a font by: its typographic family (name ID 16), else its family (ID 1). */
export function familyName(sfnt: Uint8Array): string | null {
  const recs = nameRecords(sfnt);
  return (recs.find((r) => r.id === 16) ?? recs.find((r) => r.id === 1))?.text ?? null;
}

const checksum = (data: Uint8Array) => {
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) sum = (sum + (((data[i] ?? 0) << 24) | ((data[i + 1] ?? 0) << 16) | ((data[i + 2] ?? 0) << 8) | (data[i + 3] ?? 0))) >>> 0;
  return sum;
};

/** The same font with these name records in place of its name table, every offset, checksum and the head
 *  table's checkSumAdjustment recomputed. */
function withNames(sfnt: Uint8Array, records: NameRecord[]): Uint8Array {
  const encode = (r: NameRecord) => (wide(r.platform) ? Uint8Array.from([...r.text].flatMap((c) => [c.charCodeAt(0) >> 8, c.charCodeAt(0) & 0xff])) : Uint8Array.from([...r.text].map((c) => c.charCodeAt(0) & 0xff)));
  const sorted = [...records].sort((a, b) => a.platform - b.platform || a.encoding - b.encoding || a.language - b.language || a.id - b.id);
  const strings = sorted.map(encode);
  const storage = 6 + 12 * sorted.length;
  const name = new Uint8Array(storage + strings.reduce((n, s) => n + s.length, 0));
  const nv = new DataView(name.buffer);
  nv.setUint16(2, sorted.length);
  nv.setUint16(4, storage);
  let at = 0;
  sorted.forEach((r, i) => {
    const o = 6 + i * 12;
    [r.platform, r.encoding, r.language, r.id, strings[i]!.length, at].forEach((x, k) => nv.setUint16(o + 2 * k, x));
    name.set(strings[i]!, storage + at);
    at += strings[i]!.length;
  });
  const { flavor, list } = tables(sfnt);
  const parts = list.map((t) => ({ tag: t.tag, data: t.tag === "name" ? name : Uint8Array.from(t.data) }));
  const head = parts.find((t) => t.tag === "head")!.data;
  new DataView(head.buffer, head.byteOffset).setUint32(8, 0);
  const n = parts.length;
  const pad4 = (x: number) => (x + 3) & ~3;
  const out = new Uint8Array(12 + 16 * n + parts.reduce((s, t) => s + pad4(t.data.length), 0));
  const ov = new DataView(out.buffer);
  const pow = 2 ** Math.floor(Math.log2(n));
  ov.setUint32(0, flavor);
  ov.setUint16(4, n);
  ov.setUint16(6, pow * 16);
  ov.setUint16(8, Math.log2(pow));
  ov.setUint16(10, n * 16 - pow * 16);
  let off = 12 + 16 * n;
  parts.forEach((t, i) => {
    const rec = 12 + i * 16;
    out.set([...t.tag].map((c) => c.charCodeAt(0)), rec);
    ov.setUint32(rec + 4, checksum(t.data));
    ov.setUint32(rec + 8, off);
    ov.setUint32(rec + 12, t.data.length);
    out.set(t.data, off);
    off += pad4(t.data.length);
  });
  const headAt = ov.getUint32(12 + 16 * parts.findIndex((t) => t.tag === "head") + 8);
  ov.setUint32(headAt + 8, (0xb1b0afba - checksum(out)) >>> 0);
  return out;
}

/** The instance's own names: family "Newsreader Display", its style, and the version and licence records as the
 *  source has them. */
function renamed(sfnt: Uint8Array, style: DisplayStyle): Uint8Array {
  const sub = style === "italic" ? "Italic" : "Regular";
  const own: Record<number, string> = {
    1: DISPLAY_FAMILY,
    2: sub,
    3: `${DISPLAY_FAMILY} ${sub}; opsz ${DISPLAY_AXES.opsz} wght ${DISPLAY_AXES.wght} instance`,
    4: `${DISPLAY_FAMILY} ${sub}`,
    6: `${DISPLAY_FAMILY.replace(/\s+/g, "")}-${sub}`,
  };
  const records = nameRecords(sfnt).map((r) => (r.id in own ? { ...r, text: own[r.id]! } : r));
  // The licence description (ID 13), in the words the OFL asks for, beside each family record that lacks one.
  const licence = "This Font Software is licensed under the SIL Open Font License, Version 1.1. This license is available with a FAQ at: https://openfontlicense.org";
  for (const f of records.filter((r) => r.id === 1)) {
    if (!records.some((r) => r.id === 13 && r.platform === f.platform && r.language === f.language)) records.push({ ...f, id: 13, text: licence });
  }
  return withNames(sfnt, records);
}

/** Newsreader at 72 pt, weight 400, Latin only, named "Newsreader Display": WOFF2 for the site, TrueType for the
 *  share card. */
export async function displayFont(style: DisplayStyle, format: "woff2" | "truetype"): Promise<Uint8Array> {
  const src = readFileSync(require.resolve(`@fontsource-variable/newsreader/files/newsreader-latin-opsz-${style}.woff2`));
  const ttf = renamed(new Uint8Array(await subsetFont(src, LATIN_TEXT, { targetFormat: "truetype", variationAxes: DISPLAY_AXES, preserveNameIds: KEPT_NAME_IDS })), style);
  return format === "truetype" ? ttf : new Uint8Array(await fontverter.convert(Buffer.from(ttf), "woff2", "truetype"));
}

/** A WOFF2 file back to TrueType (to read its tables in tests). */
export const woff2ToSfnt = async (woff2: Uint8Array) => new Uint8Array(await fontverter.convert(Buffer.from(woff2), "truetype", "woff2"));

/** The file name the stylesheet loads for a style (under the @display-font alias). */
export const displayFile = (style: DisplayStyle) => `newsreader-display-${style}.woff2`;

/** Writes both WOFF2 files into `dir` (vite.config.ts points the @display-font alias there). */
export async function writeDisplayFonts(dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true });
  for (const style of DISPLAY_STYLES) writeFileSync(join(dir, displayFile(style)), await displayFont(style, "woff2"));
}

/** The licences the build ships beside the fonts (dist/fonts/): each family's full OFL text, from its package. */
export const FONT_LICENCES = [
  { file: "fonts/OFL-Newsreader.txt", from: "@fontsource-variable/newsreader/LICENSE" },
  { file: "fonts/OFL-Geist.txt", from: "@fontsource-variable/geist/LICENSE" },
] as const;

export const licenceText = (from: string) => readFileSync(require.resolve(from), "utf8");
