import { z } from "zod";
import { isRoadCountry, type DoorEnd, type RoadCountry } from "./postcodes.js";

/**
 * Postcode zones (P1b road, design §2; research R14, D7; ASSUMPTIONS.md L8–L10). Pure. A road tariff
 * carries named zone tables; a zone belongs to one country and lists postcode prefixes of its own
 * `prefix_len` — single prefixes and/or inclusive ranges of equal-length strings ("26"–"31"). A postcode
 * matches by its first `prefix_len` characters, taken from its zone key (the canonical postcode without
 * its separator: PL "00-001" → "00001"). Within one table a postcode belongs to at most one zone: an
 * overlap fails the load, found by one sort-and-sweep per country (review A M3). No zone is a named
 * outcome (out_of_scope_lane), never a guess. Size is bounded before any parsing (ASSUMPTIONS.md L41).
 */

export const MAX_ZONE_TABLES = 50;
export const MAX_ZONES_PER_TABLE = 200;
/** Prefixes + ranges of one zone (a DK or NL zone may list single codes). */
export const MAX_ENTRIES_PER_ZONE = 2000;
/** Prefixes + ranges of all of a tariff's zone tables. */
export const MAX_ZONE_ENTRIES = 20_000;

/** Longest zone key per road country (NL "3011AB" is 6; its four-digit form is shorter). */
const KEY_LENGTH: Readonly<Record<RoadCountry, number>> = { NL: 6, DE: 5, BE: 4, AT: 4, DK: 4, FR: 5, IT: 5, ES: 5, PL: 5 };

const prefix = z.string().min(1).max(6);
export const ZoneWireSchema = z.object({
  id: z.string().min(1).max(80).regex(/^[A-Za-z0-9._:-]+$/),
  country: z.string().regex(/^[A-Z]{2}$/),
  prefix_len: z.number().int().min(1).max(6),
  prefixes: z.array(prefix).max(MAX_ENTRIES_PER_ZONE).optional(),
  ranges: z.array(z.object({ from: prefix, to: prefix }).strict()).max(MAX_ENTRIES_PER_ZONE).optional(),
}).strict();
export const ZoneTableWireSchema = z.array(ZoneWireSchema).min(1).max(MAX_ZONES_PER_TABLE);

const count = (v: unknown): number => (Array.isArray(v) ? v.length : 0);
/** The size limits, checked on the raw input by counting array lengths only — so an oversized tariff
 *  is refused before its entries are parsed. Malformed shapes are left to the schema. */
function zoneBudgetProblem(input: unknown): string | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const tables = Object.values(input);
  if (tables.length > MAX_ZONE_TABLES) return `at most ${MAX_ZONE_TABLES} zone tables (has ${tables.length})`;
  let total = 0;
  for (const table of tables) {
    if (!Array.isArray(table)) continue;
    if (table.length > MAX_ZONES_PER_TABLE) return `at most ${MAX_ZONES_PER_TABLE} zones per table (has ${table.length})`;
    for (const zone of table as { id?: unknown; prefixes?: unknown; ranges?: unknown }[]) {
      const n = count(zone?.prefixes) + count(zone?.ranges);
      if (n > MAX_ENTRIES_PER_ZONE) return `zone '${String(zone.id)}' has ${n} prefixes and ranges (at most ${MAX_ENTRIES_PER_ZONE})`;
      total += n;
    }
  }
  return total > MAX_ZONE_ENTRIES ? `${total} zone entries (at most ${MAX_ZONE_ENTRIES})` : null;
}

/** A tariff's zone tables by id: the size limits first, then the shape. */
export const ZoneTablesWireSchema = z
  .unknown()
  .superRefine((v, ctx) => {
    const problem = zoneBudgetProblem(v);
    if (problem) ctx.addIssue({ code: "custom", message: problem, fatal: true });
  })
  .pipe(z.record(z.string().min(1).max(80).regex(/^[A-Za-z0-9._:-]+$/), ZoneTableWireSchema));
export type ZoneWire = z.infer<typeof ZoneWireSchema>;
export type ZoneTableWire = z.infer<typeof ZoneTableWireSchema>;

/** A zone in memory: every prefix is a range [p, p]. */
export interface Zone {
  id: string;
  country: RoadCountry;
  prefix_len: number;
  ranges: { from: string; to: string }[];
}

export interface ZoneTable {
  id: string;
  zones: Zone[];
}

export type ZoneTablesResult = { ok: true; tables: Map<string, ZoneTable> } | { ok: false; errors: string[] };

const KEY_CHARS = /^[A-Z0-9]+$/;

/** The characters a postcode is zoned on: the canonical postcode without its separator. */
export const zoneKey = (postcode: string): string => postcode.replace(/[^A-Z0-9]/g, "");

/**
 * The pairs of zones (by index) that share a postcode, per country, in one sort and sweep: every range is
 * widened to the country's longest prefix length L ("6" at L = 2 covers "60"–"6Z"; '0' and 'Z' are the
 * smallest and largest key characters), so two zones overlap iff two widened intervals of different zones
 * meet. Sorted by start, an interval meets an earlier one of another zone iff its start is ≤ the largest
 * end seen among the other zones — tracked as the largest end and the largest end of any other zone.
 */
function overlappingZones(zones: readonly Zone[]): [number, number][] {
  const pairs = new Map<string, [number, number]>();
  for (const country of new Set(zones.map((z) => z.country))) {
    const own = zones.map((z, i) => ({ z, i })).filter(({ z }) => z.country === country);
    const L = Math.max(...own.map(({ z }) => z.prefix_len));
    const spans = own
      .flatMap(({ z, i }) => z.ranges.map((r) => ({ zone: i, lo: r.from.padEnd(L, "0"), hi: r.to.padEnd(L, "Z") })))
      .sort((a, b) => (a.lo < b.lo ? -1 : a.lo > b.lo ? 1 : 0));
    let best: { zone: number; hi: string } | null = null; // the largest end so far
    let other: { zone: number; hi: string } | null = null; // the largest end of a zone other than best's
    for (const s of spans) {
      const rival = best && best.zone !== s.zone ? best : other;
      if (rival && s.lo <= rival.hi) {
        const pair: [number, number] = rival.zone < s.zone ? [rival.zone, s.zone] : [s.zone, rival.zone];
        pairs.set(pair.join(","), pair);
      }
      if (!best || s.hi > best.hi) {
        if (best && best.zone !== s.zone) other = best;
        best = { zone: s.zone, hi: s.hi };
      } else if (s.zone !== best.zone && (!other || s.hi > other.hi)) {
        other = { zone: s.zone, hi: s.hi };
      }
    }
  }
  return [...pairs.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

function loadZone(table: string, w: ZoneWire, errors: string[]): Zone | null {
  const at = `zone table '${table}' zone '${w.id}'`;
  if (!isRoadCountry(w.country)) {
    errors.push(`${at}: '${w.country}' is not a road country`);
    return null;
  }
  if (w.prefix_len > KEY_LENGTH[w.country]) errors.push(`${at}: prefix_len ${w.prefix_len} is longer than a ${w.country} postcode`);
  const ranges = [...(w.prefixes ?? []).map((p) => ({ from: p, to: p })), ...(w.ranges ?? [])];
  if (ranges.length === 0) errors.push(`${at}: no prefixes or ranges`);
  for (const r of ranges) {
    for (const p of [r.from, r.to]) {
      if (!KEY_CHARS.test(p)) errors.push(`${at}: invalid prefix '${p}' (A-Z0-9 only)`);
      else if (p.length !== w.prefix_len) errors.push(`${at}: prefix '${p}' does not have length ${w.prefix_len}`);
    }
    if (r.from > r.to) errors.push(`${at}: range start '${r.from}' is after its end '${r.to}'`);
  }
  return { id: w.id, country: w.country, prefix_len: w.prefix_len, ranges };
}

/** Validate a tariff's zone tables completely (fail closed, every error named). Zone ids are unique
 *  across all tables, so a rate line or toll can name a zone by its id alone. */
export function loadZoneTables(input: unknown): ZoneTablesResult {
  const parsed = ZoneTablesWireSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${["zone_tables", ...i.path].join(".")}: ${i.message}`) };
  const errors: string[] = [];
  const ids = new Set<string>();
  const tables = new Map<string, ZoneTable>();
  for (const [id, wires] of Object.entries(parsed.data)) {
    const zones: Zone[] = [];
    for (const w of wires) {
      if (ids.has(w.id)) errors.push(`duplicate zone id '${w.id}'`);
      ids.add(w.id);
      const zone = loadZone(id, w, errors);
      if (zone) zones.push(zone);
    }
    for (const [i, j] of overlappingZones(zones)) {
      const [a, b] = [zones[i]!, zones[j]!];
      errors.push(`zone table '${id}': zones '${a.id}' and '${b.id}' overlap (one ${a.country} postcode would be in both)`);
    }
    tables.set(id, { id, zones });
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, tables };
}

export function zoneContains(zone: Zone, end: DoorEnd): boolean {
  if (zone.country !== end.country) return false;
  const key = zoneKey(end.postcode);
  if (key.length < zone.prefix_len) return false;
  const p = key.slice(0, zone.prefix_len);
  return zone.ranges.some((r) => r.from <= p && p <= r.to);
}

export type ZoneLookup = { kind: "zone"; zone: Zone } | { kind: "none"; reason: "out_of_scope_lane"; detail: string };

/** The one zone of a (loaded, overlap-free) table that holds this door, or a named no-zone outcome. */
export function lookupZone(table: ZoneTable, end: DoorEnd): ZoneLookup {
  const zone = table.zones.find((z) => zoneContains(z, end));
  return zone ? { kind: "zone", zone } : { kind: "none", reason: "out_of_scope_lane", detail: noZoneDetail(end) };
}

export const noZoneDetail = (end: DoorEnd): string => `no zone for ${end.country} ${end.postcode}`;
