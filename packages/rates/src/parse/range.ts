import { Dec } from "../../../core/src/money/dec.js";
import { parseDecimal, type NumberLocale } from "./number.js";
import { ok, unparseable, type Parsed } from "./result.js";

/**
 * Ranges and bands (research M11, M15): weight and volume intervals as sheets write them — "45-99",
 * "+ 45 kg", "bis 50", "1000+", "20-25CBM" — with numbers in the declared locale and units dropped.
 * Bounds are inclusive as written; a missing side is open. A bare number is read only as the caller
 * declares it (an upper bound in a "bis kg" column). Ranges that share an endpoint ("20-25", "25-30")
 * are named, never resolved by picking a side.
 */

export interface Range {
  from: string | null;
  to: string | null;
}

const UNITS = /\s*(?:kgs?|cbm|m3|m³|tons?|t|w\/m|ldm)\.?\s*$/i;
const NUM = "(\\d[\\d.,'  ]*)";

export function parseRange(text: string, locale: NumberLocale, bare?: "upto" | "from"): Parsed<Range> {
  const raw = text.trim();
  const t = raw.replace(/[–—]/g, "-").replace(UNITS, "").trim();
  // A bound that reads two ways ("1.000") fails the whole range with its own code, never as "not a range".
  let ambiguous: Parsed<never> | null = null;
  const num = (s: string): string | null => {
    const r = parseDecimal(s.trim(), { ...locale, strip: [] });
    if (!r.ok && r.code === "INGEST_NUMBER_AMBIGUOUS") ambiguous ??= r;
    return r.ok ? r.value : null;
  };
  const shapes: [RegExp, (m: RegExpExecArray) => Range | null][] = [
    [new RegExp(`^${NUM}\\s*-\\s*${NUM}$`), (m) => {
      const [from, to] = [num(m[1]!), num(m[2]!)];
      return from && to && Dec.parse(from).cmp(Dec.parse(to)) <= 0 ? { from, to } : null;
    }],
    [new RegExp(`^(?:\\+|ab|from|>=|≥)\\s*${NUM}$`, "i"), (m) => (num(m[1]!) ? { from: num(m[1]!), to: null } : null)],
    [new RegExp(`^${NUM}\\s*\\+$`), (m) => (num(m[1]!) ? { from: num(m[1]!), to: null } : null)],
    [new RegExp(`^(?:bis|up to|<=|≤)\\s*(?:kg\\s*)?${NUM}$`, "i"), (m) => (num(m[1]!) ? { from: null, to: num(m[1]!) } : null)],
    [new RegExp(`^${NUM}$`), (m) => {
      const n = num(m[1]!);
      if (!n || !bare) return null;
      return bare === "upto" ? { from: null, to: n } : { from: n, to: null };
    }],
  ];
  for (const [re, read] of shapes) {
    const m = re.exec(t);
    if (m) {
      const r = read(m);
      if (ambiguous) return ambiguous;
      if (r) return ok(r);
    }
  }
  return unparseable(`'${raw}' is not a range (45-99, +45, bis 50, 1000+)`);
}

/** Index pairs of ranges where one ends exactly where the next begins. */
export function sharedEndpoints(ranges: readonly Range[]): [number, number][] {
  const out: [number, number][] = [];
  ranges.forEach((a, i) => ranges.forEach((b, j) => {
    if (i < j && a.to !== null && b.from !== null && Dec.parse(a.to).cmp(Dec.parse(b.from)) === 0) out.push([i, j]);
    else if (i < j && b.to !== null && a.from !== null && Dec.parse(b.to).cmp(Dec.parse(a.from)) === 0) out.push([i, j]);
  }));
  return out;
}

/** Upper bounds only ("bis kg" 30, 50, 75 …) → contiguous whole-kg bands [0–30], [31–50], [51–75] …. */
export function bandsFromUpperBounds(uppers: readonly string[]): Parsed<{ from: string; to: string }[]> {
  const bands: { from: string; to: string }[] = [];
  let prev: Dec | null = null;
  for (const u of uppers) {
    const d = Dec.parse(u);
    if (d.round(0, "FLOOR").cmp(d) !== 0) return unparseable(`band bound ${u} is not whole kg`);
    if (prev && d.cmp(prev) <= 0) return unparseable(`band bounds must increase (${u} after ${prev})`);
    bands.push({ from: prev ? prev.add(Dec.ONE).toString() : "0", to: d.toString() });
    prev = d;
  }
  return ok(bands);
}
