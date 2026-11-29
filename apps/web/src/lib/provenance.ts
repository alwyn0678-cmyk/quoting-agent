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
  source_ref: string | null;
  tariff_id: string;
  tariff_version: string;
  content_hash: string;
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
export const FORBIDDEN_KEYS = ["buy", "sell", "rate", "amount", "minor", "total", "totals", "margin", "margin_rule_id", "margin_rule_ids", "input_minor", "output_minor", "sell_base", "cost", "price_kind", "qty"];

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isStr = (x: unknown): x is string => typeof x === "string";
const strOrNull = (x: unknown): x is string | null => x === null || typeof x === "string";
const count = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x) && x >= 0;

function pick<T>(x: unknown, keys: readonly string[], check: (o: Record<string, unknown>) => boolean): T | null {
  if (!isObj(x) || !check(x)) return null;
  return Object.fromEntries(keys.map((k) => [k, x[k] ?? null])) as T;
}

const LINE_KEYS = ["code", "description", "category", "equipment", "mode", "origin", "destination", "rate_line_id", "charge_id", "source_ref", "tariff_id", "tariff_version", "content_hash"] as const;
const FX_KEYS = ["from", "to", "base", "rate_from", "rate_to", "source", "as_of"] as const;
const SNAP_KEYS = ["tariff_id", "version", "valid_from", "valid_to", "status", "activated_by_email", "activated_at", "file_name"] as const;
const RUN_KEYS = ["kind", "candidates", "presented", "lines_checked", "fx_checked", "pricing_date", "as_of"] as const;

const line = (x: unknown) =>
  pick<ProvenanceLine>(x, LINE_KEYS, (o) =>
    ["code", "description", "category", "mode", "origin", "destination", "charge_id", "tariff_id", "tariff_version", "content_hash"].every((k) => isStr(o[k])) &&
    strOrNull(o.equipment ?? null) && strOrNull(o.rate_line_id ?? null) && strOrNull(o.source_ref ?? null));
const fx = (x: unknown) => pick<ProvenanceFx>(x, FX_KEYS, (o) => FX_KEYS.every((k) => isStr(o[k])));
const snap = (x: unknown) =>
  pick<ProvenanceSnapshot>(x, SNAP_KEYS, (o) =>
    ["tariff_id", "version", "valid_from", "valid_to", "status", "activated_at"].every((k) => isStr(o[k])) && strOrNull(o.activated_by_email ?? null) && strOrNull(o.file_name ?? null));
const run = (x: unknown) =>
  pick<RunFacts>(x, RUN_KEYS, (o) =>
    (o.kind === "priced" || o.kind === "unpriceable") && ["candidates", "presented", "lines_checked", "fx_checked"].every((k) => count(o[k])) &&
    strOrNull(o.pricing_date ?? null) && strOrNull(o.as_of ?? null));

const kept = <T>(xs: unknown, f: (x: unknown) => T | null): T[] => (Array.isArray(xs) ? xs.map(f).filter((v): v is T => v !== null) : []);

export function parseProvenance(raw: unknown): Provenance | null {
  if (!isObj(raw) || !Array.isArray(raw.options)) return null;
  const options = kept(raw.options, (o): ProvenanceOption | null =>
    isObj(o) && isStr(o.option_id) && count(o.n) && isStr(o.carrier)
      ? { option_id: o.option_id, n: o.n, carrier: o.carrier, lines: kept(o.lines, line), fx: kept(o.fx, fx) }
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

/** "file!table!carrier!equipment" as its parts (the drawer joins them with ›). */
export function sourceTrail(ref: string | null): string[] {
  return ref ? ref.split("!").map((s) => s.trim()).filter(Boolean) : [];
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
