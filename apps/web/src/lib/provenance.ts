/**
 * Receipt provenance for the review screen — read through request_provenance (migration 0041), a tenant-scoped,
 * role-checked SECURITY DEFINER RPC over quote_internals that returns provenance only: per presented option, each
 * rate-backed line's rate line, source reference, tariff version and content hash, the FX rates (not amounts) its
 * conversions used, the tariff's activation record when it came through a rate import, and the run's counts for
 * the timeline. No buy amount, sell amount, rate, margin or cost is in the RPC's output (SQL proof
 * supabase/tests/dash_request_provenance.sql) — and this parser is an allowlist besides, so a key outside it never
 * reaches a component even if the payload carried one (provenance.test.ts).
 */
import type { RunFacts } from "./timeline";

export interface ProvenanceLine {
  code: string;
  description: string;
  category: string;
  equipment: string | null;
  mode: string;
  origin: string;
  destination: string;
  rate_line_id: string | null;
  charge_id: string;
  /** null when the line has none — or when the database withheld it (`source_withheld`). */
  source_ref: string | null;
  /** The line has a source reference, but not in a recognised format with no amount in it: not shown (0041). */
  source_withheld: boolean;
  tariff_id: string;
  tariff_version: string;
}

export interface ProvenanceFx {
  from: string;
  to: string;
  base: string;
  rate_from: string;
  rate_to: string;
  source: string;
  as_of: string;
}

export interface ProvenanceOption {
  option_id: string;
  /** 1-based position among the presented options (the quotation's order). */
  n: number;
  carrier: string;
  lines: ProvenanceLine[];
  fx: ProvenanceFx[];
}

export interface ProvenanceSnapshot {
  /** The snapshot's id (0042) — what a receipt names; no hash of the tariff reaches the browser. */
  id: string | null;
  tariff_id: string;
  version: string;
  valid_from: string;
  valid_to: string;
  status: string;
  activated_by_email: string | null;
  activated_at: string;
  file_name: string | null;
}

export interface Provenance {
  run: RunFacts | null;
  model_calls: number | null;
  options: ProvenanceOption[];
  snapshots: ProvenanceSnapshot[];
}

/** Keys that name money or margin; none may appear anywhere in a parsed Provenance (tested). */
export const FORBIDDEN_KEYS = ["buy", "sell", "rate", "amount", "minor", "total", "totals", "margin", "margin_rule_id", "margin_rule_ids", "input_minor", "output_minor", "sell_base", "cost", "price_kind", "qty",
  // 0042: no hash over an amount-bearing document (a tariff, a diff) — one could test a guessed rate against it
  "content_hash", "canonical_hash", "diff_hash"];

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isStr = (x: unknown): x is string => typeof x === "string";
const strOrNull = (x: unknown): x is string | null => x === null || typeof x === "string";
const count = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x) && x >= 0;

function pick<T>(x: unknown, keys: readonly string[], check: (o: Record<string, unknown>) => boolean): T | null {
  if (!isObj(x) || !check(x)) return null;
  return Object.fromEntries(keys.map((k) => [k, x[k] ?? null])) as T;
}

const LINE_KEYS = ["code", "description", "category", "equipment", "mode", "origin", "destination", "rate_line_id", "charge_id", "source_ref", "source_withheld", "tariff_id", "tariff_version"] as const;
const FX_KEYS = ["from", "to", "base", "rate_from", "rate_to", "source", "as_of"] as const;
const SNAP_KEYS = ["id", "tariff_id", "version", "valid_from", "valid_to", "status", "activated_by_email", "activated_at", "file_name"] as const;
const RUN_KEYS = ["kind", "candidates", "presented", "lines_checked", "fx_checked", "pricing_date", "as_of"] as const;

const line = (x: unknown) =>
  pick<ProvenanceLine>(x, LINE_KEYS, (o) =>
    ["code", "description", "category", "mode", "origin", "destination", "charge_id", "tariff_id", "tariff_version"].every((k) => isStr(o[k])) &&
    strOrNull(o.equipment ?? null) && strOrNull(o.rate_line_id ?? null) && strOrNull(o.source_ref ?? null) && (o.source_withheld === undefined || typeof o.source_withheld === "boolean"));
const lineOf = (x: unknown): ProvenanceLine | null => {
  const l = line(x);
  if (!l) return null;
  const withheld = l.source_withheld === true || (l.source_ref !== null && !sourceRefShown(l.source_ref));
  return { ...l, source_ref: withheld ? null : l.source_ref, source_withheld: withheld };
};
const fx = (x: unknown) => pick<ProvenanceFx>(x, FX_KEYS, (o) => FX_KEYS.every((k) => isStr(o[k])));
const snap = (x: unknown) =>
  pick<ProvenanceSnapshot>(x, SNAP_KEYS, (o) =>
    ["tariff_id", "version", "valid_from", "valid_to", "status", "activated_at"].every((k) => isStr(o[k])) && strOrNull(o.id ?? null) && strOrNull(o.activated_by_email ?? null) && strOrNull(o.file_name ?? null));
const run = (x: unknown) =>
  pick<RunFacts>(x, RUN_KEYS, (o) =>
    (o.kind === "priced" || o.kind === "unpriceable") && ["candidates", "presented", "lines_checked", "fx_checked"].every((k) => count(o[k])) &&
    strOrNull(o.pricing_date ?? null) && strOrNull(o.as_of ?? null));

const kept = <T>(xs: unknown, f: (x: unknown) => T | null): T[] => (Array.isArray(xs) ? xs.map(f).filter((v): v is T => v !== null) : []);

export function parseProvenance(raw: unknown): Provenance | null {
  if (!isObj(raw) || !Array.isArray(raw.options)) return null;
  const options = kept(raw.options, (o): ProvenanceOption | null =>
    isObj(o) && isStr(o.option_id) && count(o.n) && isStr(o.carrier)
      ? { option_id: o.option_id, n: o.n, carrier: o.carrier, lines: kept(o.lines, lineOf), fx: kept(o.fx, fx) }
      : null,
  );
  return { run: run(raw.run), model_calls: count(raw.model_calls) ? raw.model_calls : null, options, snapshots: kept(raw.snapshots, snap) };
}

/** The narrow slice of a Supabase client this needs (structural, like dashboard.ts). */
export interface RpcReader {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The selected request's provenance; null when the RPC refuses or fails (the drawer says it is unavailable). */
export async function readProvenance(client: RpcReader, requestId: string, log: (msg: string, e: unknown) => void = console.error): Promise<Provenance | null> {
  if (!UUID_RE.test(requestId)) return null;
  const { data, error } = await client.rpc("request_provenance", { p_request_id: requestId });
  if (error) {
    log(`request_provenance: refused or failed for ${requestId}`, error);
    return null;
  }
  return parseProvenance(data);
}

const STATIC_REF = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,100}\.(xlsx|xlsm|xls|csv)(![^!·]{1,80}){1,4}$/;
const IMPORT_REF = /^sha256:([0-9a-f]{64}) · ([^!·]{1,80}![A-Z]{1,3}[0-9]{1,7}) · ([A-Za-z0-9][A-Za-z0-9._:/-]{0,119})@([0-9]{1,6})$/;
const CODES = "eur|usd|gbp|cny|rmb|sgd|zar|brl|hkd|inr|jpy|chf|aud|cad|nzd|sek|nok|dkk|pln|aed|try|mxn|krw";
const AMOUNT = [
  new RegExp(`(^|[^a-z])(${CODES})\\s*[0-9]`, "i"),
  new RegExp(`[0-9]\\s*(${CODES})([^a-z]|$)`, "i"),
  /[€$£¥₹]/,
  /[0-9]{1,3}([.,][0-9]{3})+[.,][0-9]{1,2}([^0-9]|$)/,
  /(rate|price|cost|buy|sell|margin|tarif|preis|kosten|prijs|pay|paid)[^0-9a-z]{0,3}[0-9]/i,
];

/**
 * Whether a source reference may be shown — the mirror of the database's provenance_source_ref (0041; the same case
 * table runs in both): one of the two shapes this codebase writes (a static tariff's "<file>.xlsx!<lane>!<carrier>…",
 * the importer's "sha256:<hex> · <sheet>!<cell> · <mapping>@<version>") and no amount in it. The database decides;
 * this only keeps the browser from showing what it would have withheld.
 */
export function sourceRefShown(ref: string): boolean {
  return (STATIC_REF.test(ref) || IMPORT_REF.test(ref)) && !AMOUNT.some((r) => r.test(ref));
}

/** A source reference as its trail (the drawer joins it with ›): "file!table!carrier!equipment" as its parts; the
 *  importer's reference as the file (its hash, shortened), the cell and the mapping version. */
export function sourceTrail(ref: string | null): string[] {
  if (!ref) return [];
  const m = IMPORT_REF.exec(ref);
  if (m) return [`file ${m[1]!.slice(0, 12)}…`, m[2]!, `${m[3]} v${m[4]}`];
  return ref.split("!").map((s) => s.trim()).filter(Boolean);
}

/** The tariff version(s) each option was priced from; `shared` only when every option names the same single one. */
export function snapshotSummary(p: Provenance | null): { shared: string | null; perOption: Record<string, string> } {
  if (!p) return { shared: null, perOption: {} };
  const perOption: Record<string, string> = {};
  for (const o of p.options) {
    const versions = [...new Set(o.lines.map((l) => l.tariff_version))];
    if (versions.length > 0) perOption[o.option_id] = versions.join(" + ");
  }
  const all = new Set(Object.values(perOption));
  const single = Object.values(perOption).every((v) => !v.includes(" + "));
  return { shared: all.size === 1 && single ? [...all][0]! : null, perOption };
}

/** The snapshot's rates are units per one base currency: "1 EUR = 1.1234 USD". */
export function fxRateText(f: ProvenanceFx): string {
  const sides = [
    [f.from, f.rate_from],
    [f.to, f.rate_to],
  ].filter(([cur]) => cur !== f.base);
  return `1 ${f.base} = ${sides.map(([cur, r]) => `${r} ${cur}`).join(" = ")}`;
}

/** The activation record of the tariff version a line was priced from; null when it was not loaded by a rate import. */
export function snapshotFor(p: Provenance, l: ProvenanceLine): ProvenanceSnapshot | null {
  return p.snapshots.find((s) => s.tariff_id === l.tariff_id && s.version === l.tariff_version) ?? null;
}
