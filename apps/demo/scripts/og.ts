import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { inflateSync } from "node:zlib";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import type { DemoTrace } from "../src/data/types.js";
import { HERO_EXAMPLE } from "../src/site.js";
import { SHARE_SIZE, shareCard, shareSvg } from "../src/share.js";
import { DISPLAY_STYLES, displayFont } from "./fonts.js";

/**
 * Build-time only (vite.config.ts): the share card as a PNG, from the exported hero trace in public/data.
 * resvg (WebAssembly, no native binary) renders the SVG with the card's own fonts and no system fonts, so
 * every machine renders the same image.
 */

const require = createRequire(import.meta.url);

/** A WOFF 1.0 file → the sfnt (TrueType/OpenType) it wraps; resvg reads sfnt only. */
export function woffToSfnt(woff: Uint8Array): Uint8Array {
  const v = new DataView(woff.buffer, woff.byteOffset, woff.byteLength);
  if (v.getUint32(0) !== 0x774f4646) throw new Error("not a WOFF 1.0 file");
  const flavor = v.getUint32(4);
  const n = v.getUint16(12);
  const tables = Array.from({ length: n }, (_, i) => {
    const at = 44 + i * 20;
    const [offset, comp, orig] = [v.getUint32(at + 4), v.getUint32(at + 8), v.getUint32(at + 12)];
    const raw = woff.subarray(offset, offset + comp);
    return { tag: v.getUint32(at), checksum: v.getUint32(at + 16), data: comp < orig ? new Uint8Array(inflateSync(raw)) : raw };
  });
  const pad4 = (x: number) => (x + 3) & ~3;
  const size = 12 + 16 * n + tables.reduce((s, t) => s + pad4(t.data.length), 0);
  const out = new Uint8Array(size);
  const o = new DataView(out.buffer);
  const pow = 2 ** Math.floor(Math.log2(n));
  o.setUint32(0, flavor);
  o.setUint16(4, n);
  o.setUint16(6, pow * 16);
  o.setUint16(8, Math.log2(pow));
  o.setUint16(10, n * 16 - pow * 16);
  let at = 12 + 16 * n;
  tables.forEach((t, i) => {
    const rec = 12 + i * 16;
    o.setUint32(rec, t.tag);
    o.setUint32(rec + 4, t.checksum);
    o.setUint32(rec + 8, at);
    o.setUint32(rec + 12, t.data.length);
    out.set(t.data, at);
    at += pad4(t.data.length);
  });
  return out;
}

/** Geist at the card's three weights (static WOFF, unpacked here); the serif is the site's own display cut. */
const SANS = ["400", "500", "600"].map((w) => `@fontsource/geist/files/geist-latin-${w}-normal.woff`);

let wasm: Promise<void> | null = null;

/** The share card PNG for the hero run, from the trace file in `dataDir`. */
export async function shareCardPng(dataDir: string): Promise<Uint8Array> {
  const trace = JSON.parse(readFileSync(`${dataDir}/traces/${HERO_EXAMPLE}.json`, "utf8")) as DemoTrace;
  const card = shareCard(trace);
  if (!card) throw new Error(`share card: ${HERO_EXAMPLE} has no refused total to show`);
  wasm ??= initWasm(readFileSync(require.resolve("@resvg/resvg-wasm/index_bg.wasm")));
  await wasm;
  const fontBuffers = [...SANS.map((f) => woffToSfnt(readFileSync(require.resolve(f)))), ...(await Promise.all(DISPLAY_STYLES.map((s) => displayFont(s, "truetype"))))];
  const resvg = new Resvg(shareSvg(card), { font: { fontBuffers, defaultFontFamily: "Geist" }, fitTo: { mode: "original" } });
  const image = resvg.render();
  if (image.width !== SHARE_SIZE.width || image.height !== SHARE_SIZE.height) throw new Error(`share card: rendered ${image.width} × ${image.height}`);
  const png = image.asPng();
  image.free();
  resvg.free();
  return png;
}
