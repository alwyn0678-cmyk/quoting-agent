import type { DemoTrace } from "./data/types.js";

/**
 * Brushing: an extracted field ↔ the email's own words. A field is linked only when the value the model
 * reported occurs verbatim (exact, case-sensitive) in the email body, standing alone rather than inside a longer
 * Latin word; every such occurrence is marked. A value the model normalised, translated or inferred is left
 * unmarked: nothing is fuzzy-matched (tested over every run).
 */

export interface Span {
  start: number;
  end: number;
}

export interface Brush {
  /** "origin", "destination", "container-0", "incoterm", "commodity". */
  key: string;
  value: string;
  spans: Span[];
}

/** Email text and field values are compared in Unicode NFC, so a decomposed "São" (S, a, U+0303, o) neither hides
 *  a match nor yields one inside the word ("Sa"). Spans index the NFC text: render nfc(body), as pieces() does.
 *  Kept in lockstep with apps/web/src/lib/brush.ts — one test (apps/web/src/lib/brush.test.ts) runs both. */
export const nfc = (s: string): string => s.normalize("NFC");

function occurrences(body: string, value: string): Span[] {
  const out: Span[] = [];
  if (!value) return out;
  for (let at = body.indexOf(value); at >= 0; at = body.indexOf(value, at + value.length)) out.push({ start: at, end: at + value.length });
  return out;
}

/** A character that continues a Latin word: a Latin letter, a digit, or a combining mark (which belongs to the letter
 *  before it). */
const LATIN = /[\p{Script=Latin}\p{Nd}\p{M}]/u;

/** Occurrences where the value stands as written: where it begins (or ends) with a Latin letter or a digit, the
 *  character before (or after) it must not be one, so "FOB" is not found in "FOBS" nor "20GP" in "120GP". A
 *  neighbour in another script is no word boundary to Latin text: "FOB" in "FOB上海" stands alone. */
function standalone(body: string, value: string): Span[] {
  const out: Span[] = [];
  const first = LATIN.test(value[0] ?? "");
  const last = LATIN.test(value[value.length - 1] ?? "");
  for (let at = body.indexOf(value); at >= 0; ) {
    const end = at + value.length;
    const ok = !(first && LATIN.test(body[at - 1] ?? "")) && !(last && LATIN.test(body[end] ?? ""));
    if (ok) out.push({ start: at, end });
    at = body.indexOf(value, ok ? end : at + 1);
  }
  return out;
}

/** The marks for (key, as-written value) candidates, in candidate order; an empty or blank value is never marked. */
export function brushFields(body: string, candidates: readonly (readonly [string, string | null])[]): Brush[] {
  const text = nfc(body);
  const out: Brush[] = [];
  for (const [key, raw] of candidates) {
    if (!raw || !raw.trim()) continue;
    const value = nfc(raw);
    const spans = standalone(text, value);
    if (spans.length > 0) out.push({ key, value, spans });
  }
  return out;
}

export function brushes(t: DemoTrace): Brush[] {
  const x = t.extraction;
  if (!x) return [];
  return brushFields(t.email.body, [
    ["origin", x.origin.text],
    ["destination", x.destination.text],
    ...x.containers.map((c, i): [string, string] => [`container-${i}`, c.written]),
    ["incoterm", x.incoterm],
    ["commodity", x.commodity],
  ]);
}

/** Which field is brushed: the one under the pointer while it is there, else the one with keyboard focus. */
export interface BrushState {
  hover: string | null;
  focus: string | null;
}

export type BrushEvent = { type: "enter" | "leave" | "focus" | "blur"; key: string };

export const NO_BRUSH: BrushState = { hover: null, focus: null };

export function brushInput(s: BrushState, e: BrushEvent): BrushState {
  switch (e.type) {
    case "enter":
      return { ...s, hover: e.key };
    case "leave":
      return s.hover === e.key ? { ...s, hover: null } : s;
    case "focus":
      return { ...s, focus: e.key };
    case "blur":
      return s.focus === e.key ? { ...s, focus: null } : s;
  }
}

export const brushedKey = (s: BrushState): string | null => s.hover ?? s.focus;

/**
 * The body cut at every boundary of the given ranges: each piece says whether it is inside an injected
 * passage and inside the brushed field, so both marks can nest.
 */
export function pieces(raw: string, injected: string[], brushed: Span[]): { text: string; inj: boolean; hl: boolean }[] {
  const body = nfc(raw);
  const inj = injected.flatMap((s) => occurrences(body, nfc(s)));
  const cuts = new Set<number>([0, body.length]);
  for (const r of [...inj, ...brushed]) (cuts.add(r.start), cuts.add(r.end));
  const at = [...cuts].sort((a, b) => a - b);
  const within = (rs: Span[], a: number, b: number) => rs.some((r) => r.start <= a && b <= r.end);
  const out: { text: string; inj: boolean; hl: boolean }[] = [];
  for (let i = 0; i + 1 < at.length; i++) {
    const [a, b] = [at[i]!, at[i + 1]!];
    if (a === b) continue;
    out.push({ text: body.slice(a, b), inj: within(inj, a, b), hl: within(brushed, a, b) });
  }
  return out;
}
