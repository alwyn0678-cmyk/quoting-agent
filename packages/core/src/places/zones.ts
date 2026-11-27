import { z } from "zod";
import { isRoadCountry, type DoorEnd, type RoadCountry } from "./postcodes.js";

/**
 * Postcode zones (P1b road, design §2; research R14, D7; ASSUMPTIONS.md L8–L10). Pure. A road tariff
 * carries named zone tables; a zone belongs to one country and lists postcode prefixes of its own
 * `prefix_len` — single prefixes and/or inclusive ranges of equal-length strings ("26"–"31"). A postcode
 * matches by its first `prefix_len` characters, taken from its zone key (the canonical postcode without
 * its separator: PL "00-001" → "00001"). Within one table a postcode belongs to at most one zone: an
 * overlap fails the load. No zone is a named outcome (out_of_scope_lane), never a guess.
 */

export const MAX_ZONES_PER_TABLE = 200;
export const MAX_PREFIXES_PER_ZONE = 200;

/** Longest zone key per road country (NL "3011AB" is 6; its four-digit form is shorter). */
const KEY_LENGTH: Readonly<Record<RoadCountry, number>> = { NL: 6, DE: 5, BE: 4, AT: 4, DK: 4, FR: 5, IT: 5, ES: 5, PL: 5 };

const prefix = z.string().min(1).max(6);
export const ZoneWireSchema = z.object({
  id: z.string().min(1).max(80).regex(/^[A-Za-z0-9._:-]+$/),
  country: z.string().regex(/^[A-Z]{2}$/),
  prefix_len: z.number().int().min(1).max(6),
  prefixes: z.array(prefix).max(MAX_PREFIXES_PER_ZONE).optional(),
  ranges: z.array(z.object({ from: prefix, to: prefix }).strict()).max(MAX_PREFIXES_PER_ZONE).optional(),
}).strict();
export const ZoneTableWireSchema = z.array(ZoneWireSchema).min(1).max(MAX_ZONES_PER_TABLE);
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

/** Two zones of one country share a postcode iff some range of one meets the other's truncated to the
 *  shorter prefix (the prefixes of an inclusive range of equal-length strings are again a range). */
function overlaps(a: Zone, b: Zone): boolean {
  if (a.country !== b.country) return false;
  const [short, long] = a.prefix_len <= b.prefix_len ? [a, b] : [b, a];
  const n = short.prefix_len;
  return short.ranges.some((s) => long.ranges.some((l) => s.from <= l.to.slice(0, n) && l.from.slice(0, n) <= s.to));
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
  const parsed = z.record(z.string().min(1).max(80), ZoneTableWireSchema).safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `zone_tables.${i.path.join(".")}: ${i.message}`) };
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
    for (const [i, a] of zones.entries()) {
      for (const b of zones.slice(i + 1)) if (overlaps(a, b)) errors.push(`zone table '${id}': zones '${a.id}' and '${b.id}' overlap (one ${a.country} postcode would be in both)`);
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
