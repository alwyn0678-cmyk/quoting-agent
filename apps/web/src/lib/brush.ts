/**
 * Brushing: an extracted field ↔ the email's own words — the demo's rule (apps/demo/src/brush.ts), copied because
 * apps/web builds standalone with no cross-package runtime import; brush.test.ts holds the copy identical to the
 * demo's on every exported run. A field is linked only when the value the model reported occurs verbatim (exact,
 * case-sensitive) in the email body, standing alone rather than inside a longer Latin word; every such occurrence is
 * marked. A value the model normalised, translated or inferred is left unmarked: nothing is fuzzy-matched.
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
 *  a match nor yields one inside the word ("Sa"). Spans index the NFC text: render nfc(body), as pieces() does. */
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
 *  character before (or after) it must not be one. A neighbour in another script is no word boundary to Latin text. */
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

/** The marks for (key, as-written value) candidates, in candidate order; an empty or absent value is never marked. */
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

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
/** A non-blank string (fields.ts's rule: a whitespace-only value is no value). */
const str = (x: unknown): string | null => (typeof x === "string" && x.trim() ? x : null);

/**
 * The as-written fields of a stored extraction (quote_requests.extraction, the pipeline's ShipmentRequest): origin
 * and destination as the email wrote them, each container type as written, the incoterm and the commodity — the
 * same five the demo exports (scripts/demo/export.ts). Untrusted jsonb: anything malformed yields no candidates.
 */
export function extractionFields(x: unknown): [string, string | null][] {
  if (!isObj(x) || !isObj(x.origin) || !isObj(x.destination) || !isObj(x.cargo)) return [];
  const containers = Array.isArray(x.cargo.containers) ? x.cargo.containers : [];
  return [
    ["origin", str(x.origin.raw)],
    ["destination", str(x.destination.raw)],
    // a container line without a quantity is not shown (fields.ts) and so has no number to link; the index stays the
    // line's own, as fields.ts numbers it
    ...containers.flatMap((c, i): [string, string | null][] => (isObj(c) && typeof c.qty === "number" ? [[`container-${i}`, str(c.type_raw)]] : [])),
    ["incoterm", str(x.incoterm)],
    ["commodity", str(x.cargo.commodity)],
  ];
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
 * The body cut at every boundary of the given ranges: each piece says whether it is inside an injected passage and
 * inside the brushed field. The dashboard passes no injected passages (the flag is boolean until a deterministic
 * detector exists); the parameter keeps the demo's signature, so the two stay comparable.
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
