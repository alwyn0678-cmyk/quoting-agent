import { createHash } from "node:crypto";
import { Dec } from "../../core/src/money/dec.js";
import { canonicalJson, type ChargeWire, type RateLineEnd, type RateLineWire } from "../../core/src/tariff/model.js";
import type { LineProvenance } from "./interpret.js";
import type { ImportTariff } from "./tariff.js";

/**
 * The diff against the active snapshot (research D7, the Maersk "Changed Corridors" shape): every
 * charge keyed by mode · carrier · origin · destination · equipment · charge · price kind, in a bucket —
 * ADDED, REMOVED, CHANGED (each changed field old → new with Δ and Δ%), VALIDITY_ONLY or UNCHANGED
 * (counted, not listed) — plus lane coverage before and after. Rows sort by |Δ%|, largest first, and
 * each cites its source cell. The report's hash is stored with the activation, so what the reviewer saw
 * is what was activated.
 */

export type DiffBucket = "ADDED" | "REMOVED" | "CHANGED" | "VALIDITY_ONLY" | "UNCHANGED";

export interface DiffKey {
  mode: string;
  carrier: string;
  origin: string;
  destination: string;
  /** ISO 6346 for container lines; "" otherwise (road zones and airports are the ends). */
  equipment: string;
  charge: string;
  price_kind: string;
}

export interface DiffChange {
  field: string;
  old: string | null;
  new: string | null;
  /** new − old, for amounts in the same currency. */
  delta: string | null;
  /** Δ ÷ old × 100, to 2 dp (null when old is 0 or the field is not an amount). */
  delta_pct: string | null;
}

export interface DiffSide {
  tariff_id: string;
  line_id: string;
  valid_from: string;
  /** null = open-ended (INGEST_UFN): the reviewer's end date fills it at activation. */
  valid_to: string | null;
  /** The amount as read ("2950 USD", or "bands" / "breaks" for structured freight). */
  amount: string;
  /** The new side's cell ("FCL Q1!G6"); the old side's line receipt. */
  source: string;
}

export interface DiffRow {
  bucket: Exclude<DiffBucket, "UNCHANGED">;
  key: DiffKey;
  key_text: string;
  old: DiffSide | null;
  new: DiffSide | null;
  changes: DiffChange[];
  /** The largest |Δ%| of the row's changes (sort order), or null. */
  max_abs_delta_pct: string | null;
}

export interface LaneCoverage {
  mode: string;
  carrier: string;
  origin: string;
  destination: string;
  before: string[];
  after: string[];
  status: "kept" | "added" | "dropped" | "changed";
}

export interface DiffReport {
  rows: DiffRow[];
  counts: Record<DiffBucket, number>;
  coverage: LaneCoverage[];
  hash: string;
}

export const endText = (e: RateLineEnd): string =>
  "unlocode" in e ? e.unlocode : "iata" in e ? e.iata : "zone" in e ? e.zone : "group" in e ? `group:${e.group}` : "country" in e ? `country:${e.country}` : "any";

interface Entry {
  key: DiffKey;
  keyText: string;
  tariff: ImportTariff;
  line: RateLineWire;
  charge: ChargeWire;
  validFrom: string;
  validTo: string | null;
  source: string;
}

function entries(tariffs: readonly ImportTariff[], cellOf: (line: RateLineWire, charge: ChargeWire) => string): Entry[] {
  return tariffs.flatMap((t) => t.lines.flatMap((l) => l.charges.map((c) => {
    const key: DiffKey = {
      mode: l.mode, carrier: l.carrier, origin: endText(l.origin), destination: endText(l.destination),
      equipment: l.equipment ?? "", charge: c.id, price_kind: l.price_kind,
    };
    return {
      key, keyText: [key.mode, key.carrier, key.origin, key.destination, key.equipment || "–", key.charge, key.price_kind].join(" · "),
      tariff: t, line: l, charge: c, validFrom: l.valid_from ?? t.valid_from, validTo: l.valid_to ?? t.valid_to ?? null, source: cellOf(l, c),
    };
  })));
}

/** A charge's comparable amounts by field name, and its structural fields. */
function fields(c: ChargeWire): { amounts: Map<string, string>; other: Map<string, string> } {
  const amounts = new Map<string, string>();
  const canon = (s: string) => Dec.parse(s).toString();
  if (c.rate !== undefined) amounts.set("rate", canon(c.rate));
  if (c.min !== undefined) amounts.set("min", canon(c.min));
  if (c.max !== undefined) amounts.set("max", canon(c.max));
  for (const b of c.breaks ?? []) amounts.set(`break ${canon(b.min_kg)} kg`, canon(b.rate));
  for (const b of c.bands ?? []) amounts.set(`band ${canon(b.from_kg)}–${b.to_kg === undefined ? "" : canon(b.to_kg)} kg ${b.basis}`, canon(b.rate));
  const other = new Map<string, string>([["basis", c.basis], ["currency", c.currency], ["category", c.category]]);
  if (c.percent_of) other.set("percent_of", [...c.percent_of].sort().join(","));
  if (c.fuel) other.set("fuel", canonicalJson(c.fuel));
  if (c.zone_rates) other.set("zone_rates", canonicalJson(c.zone_rates));
  return { amounts, other };
}

const pct = (delta: Dec, old: Dec): string | null => (old.isZero() ? null : Dec.divRound(delta.mul(Dec.fromInt(100)), old, 2, "HALF_EVEN").toString());
const abs = (s: string): Dec => (Dec.parse(s).isNegative() ? Dec.parse(s).neg() : Dec.parse(s));

function compare(a: ChargeWire, b: ChargeWire): DiffChange[] {
  const [fa, fb] = [fields(a), fields(b)];
  const changes: DiffChange[] = [];
  for (const name of [...new Set([...fa.other.keys(), ...fb.other.keys()])].sort()) {
    const [o, n] = [fa.other.get(name) ?? null, fb.other.get(name) ?? null];
    if (o !== n) changes.push({ field: name, old: o, new: n, delta: null, delta_pct: null });
  }
  const sameCurrency = a.currency === b.currency;
  for (const name of [...new Set([...fa.amounts.keys(), ...fb.amounts.keys()])]) {
    const [o, n] = [fa.amounts.get(name) ?? null, fb.amounts.get(name) ?? null];
    if (o === n) continue;
    const delta = o !== null && n !== null && sameCurrency ? Dec.parse(n).sub(Dec.parse(o)) : null;
    changes.push({ field: name, old: o, new: n, delta: delta?.toString() ?? null, delta_pct: delta ? pct(delta, Dec.parse(o!)) : null });
  }
  return changes;
}

const amountText = (c: ChargeWire): string =>
  c.rate !== undefined ? `${Dec.parse(c.rate).toString()} ${c.currency}` : c.bands ? `bands ${c.currency}` : c.fuel ? `fuel ${c.fuel.series}` : c.currency;
const side = (e: Entry): DiffSide => ({ tariff_id: e.tariff.id, line_id: e.line.id, valid_from: e.validFrom, valid_to: e.validTo, amount: amountText(e.charge), source: e.source });

function maxAbs(changes: readonly DiffChange[]): string | null {
  const ps = changes.flatMap((c) => (c.delta_pct === null ? [] : [abs(c.delta_pct)]));
  return ps.length === 0 ? null : ps.reduce((m, p) => m.max(p)).toString();
}

/** Pairs within one key: equal start dates first, then a lone old with a lone new. */
function pairUp(olds: Entry[], news: Entry[]): { pairs: [Entry, Entry][]; added: Entry[]; removed: Entry[] } {
  const pairs: [Entry, Entry][] = [];
  const restOld = [...olds];
  const restNew: Entry[] = [];
  for (const n of news) {
    const i = restOld.findIndex((o) => o.validFrom === n.validFrom);
    if (i >= 0) pairs.push([restOld.splice(i, 1)[0]!, n]);
    else restNew.push(n);
  }
  if (restOld.length === 1 && restNew.length === 1) return { pairs: [...pairs, [restOld[0]!, restNew[0]!]], added: [], removed: [] };
  return { pairs, added: restNew, removed: restOld };
}

const BUCKET_ORDER: Record<DiffRow["bucket"], number> = { CHANGED: 0, ADDED: 1, REMOVED: 2, VALIDITY_ONLY: 3 };

export function diffTariffs(previous: readonly ImportTariff[], next: readonly ImportTariff[], provenance: readonly LineProvenance[] = []): DiffReport {
  const prov = new Map(provenance.map((p) => [p.line_id, p]));
  const olds = entries(previous, (l) => l.source_ref);
  const news = entries(next, (l, c) => prov.get(l.id)?.charges[c.id] ?? l.source_ref);
  const keys = [...new Set([...olds, ...news].map((e) => e.keyText))].sort();
  const rows: DiffRow[] = [];
  const counts: Record<DiffBucket, number> = { ADDED: 0, REMOVED: 0, CHANGED: 0, VALIDITY_ONLY: 0, UNCHANGED: 0 };
  for (const k of keys) {
    const { pairs, added, removed } = pairUp(olds.filter((e) => e.keyText === k), news.filter((e) => e.keyText === k));
    for (const e of added) rows.push({ bucket: "ADDED", key: e.key, key_text: k, old: null, new: side(e), changes: [], max_abs_delta_pct: null });
    for (const e of removed) rows.push({ bucket: "REMOVED", key: e.key, key_text: k, old: side(e), new: null, changes: [], max_abs_delta_pct: null });
    for (const [o, n] of pairs) {
      const changes = compare(o.charge, n.charge);
      const validity = o.validFrom !== n.validFrom || o.validTo !== n.validTo;
      if (changes.length > 0) rows.push({ bucket: "CHANGED", key: n.key, key_text: k, old: side(o), new: side(n), changes, max_abs_delta_pct: maxAbs(changes) });
      else if (validity) rows.push({ bucket: "VALIDITY_ONLY", key: n.key, key_text: k, old: side(o), new: side(n), changes: [], max_abs_delta_pct: null });
      else counts.UNCHANGED += 1;
    }
  }
  for (const r of rows) counts[r.bucket] += 1;
  rows.sort((a, b) => {
    const [pa, pb] = [a.max_abs_delta_pct, b.max_abs_delta_pct];
    if (pa !== null && pb !== null && pa !== pb) return Dec.parse(pb).cmp(Dec.parse(pa));
    if ((pa === null) !== (pb === null)) return pa === null ? 1 : -1;
    return BUCKET_ORDER[a.bucket] - BUCKET_ORDER[b.bucket] || (a.key_text < b.key_text ? -1 : a.key_text > b.key_text ? 1 : 0);
  });
  const coverage = laneCoverage(previous, next);
  const hash = createHash("sha256").update(canonicalJson({ rows, counts, coverage })).digest("hex");
  return { rows, counts, coverage, hash };
}

function laneCoverage(previous: readonly ImportTariff[], next: readonly ImportTariff[]): LaneCoverage[] {
  const lanes = new Map<string, { lane: Omit<LaneCoverage, "before" | "after" | "status">; before: Set<string>; after: Set<string> }>();
  const add = (tariffs: readonly ImportTariff[], which: "before" | "after") => {
    for (const l of tariffs.flatMap((t) => t.lines)) {
      const lane = { mode: l.mode, carrier: l.carrier, origin: endText(l.origin), destination: endText(l.destination) };
      const k = canonicalJson(lane);
      const entry = lanes.get(k) ?? { lane, before: new Set<string>(), after: new Set<string>() };
      entry[which].add(l.equipment ?? "*");
      lanes.set(k, entry);
    }
  };
  add(previous, "before");
  add(next, "after");
  return [...lanes.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, e]) => {
    const [before, after] = [[...e.before].sort(), [...e.after].sort()];
    const status = before.length === 0 ? "added" : after.length === 0 ? "dropped" : before.join() === after.join() ? "kept" : "changed";
    return { ...e.lane, before, after, status };
  });
}
