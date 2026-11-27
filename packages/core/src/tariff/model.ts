import { createHash } from "node:crypto";
import { z } from "zod";
import { Dec } from "../money/dec.js";
import { CURRENCIES, fromMajor, isCurrency, type Currency, type Money } from "../money/money.js";
import { isKnownAirport } from "../places/airports.js";
import { isIsoType, type IsoType } from "../places/equipment.js";
import type { LaneEnd, PortGroups } from "../places/places.js";
import { loadZoneTables, ZoneTablesWireSchema, type Zone, type ZoneTable } from "../places/zones.js";
import {
  DEFAULT_GAUGE, DEFAULT_LDM_WIDTH_M, DEFAULT_STACK_MAX_HEIGHT_CM, DEFAULT_TRUCK, DEFAULT_WEIGHT_STEP_KG,
  type Gauge, type GroupageLimits, type RoadCwRule, type TruckCapacity, type WeightStep,
} from "../modes/road.js";
import { DEFAULT_FUEL_MAX_AGE_DAYS, FuelRuleWireSchema, loadFuelRule, type FuelRule } from "../pricing/fuel.js";
import { IsoDateSchema } from "../time/dates.js";

/**
 * Canonical tariffs. A tariff is an immutable, versioned snapshot of one rate source; it holds rate
 * lines (one carrier offer for one lane end pair and, for FCL, one equipment type) and each line holds
 * charge definitions with an explicit basis. Wire form = JSON with decimal strings; `loadTariff`
 * validates it completely (fail closed, every error named) and returns the in-memory form with exact
 * decimals, money clamps and a content hash over the canonical serialisation.
 * AIR lines (P1b) have airport ends (listed airports only, places/airports.ts), a volume divisor and
 * per-kg charges; a weight-break freight charge holds N as its own rate, M as its min and Q-breaks in
 * `breaks` (research D1, D5, D6).
 * Road lines (P1b road) have zone ends (the tariff's `zone_tables`, places/zones.ts). An LTL line holds
 * its chargeable-weight rule as written (modes/road.ts), its groupage limits and ONE WEIGHT_BAND freight
 * charge: integer source bands [from, to] become half-open [from, to + 1) — CW is whole kg, because
 * weight steps are — each with its basis (PER_100KG or PER_SHIPMENT) and the band floor policy. An FTL
 * line is a zone → zone flat rate per truck (PER_TRUCK). Road lines may carry a diesel floater
 * (FUEL_INDEX: a fuel rule over the line's fuel-bearing charges — by default its FREIGHT charges) and a
 * toll by destination zone (PER_100KG_ZONE, LTL; a toll as a % of freight is PCT_OF). Road research:
 * docs/research/road-eu-pricing-worked-examples.md (D1, D4–D6, D8, D9, D11).
 */

export const MAX_LINES_PER_TARIFF = 5000;
export const MAX_CHARGES_PER_LINE = 50;
export const MAX_CARRIERS_PER_SNAPSHOT = 20;
export const MAX_BREAKS_PER_CHARGE = 20;
export const MAX_BANDS_PER_CHARGE = 50;
/** Volume divisor when an AIR line states none: 6000 cm³ per kg (research R3, D1). */
export const DEFAULT_VOLUME_DIVISOR = "6000";

export const ChargeBasisSchema = z.enum([
  "PER_CONTAINER", "PER_TEU", "PER_SHIPMENT", "PER_BL", "PER_WM", "PER_CBM", "PER_TON", "PCT_OF",
  "PER_KG_CHARGEABLE", "PER_KG_GROSS", "WEIGHT_BAND", "PER_TRUCK", "FUEL_INDEX", "PER_100KG_ZONE",
]);
export const ChargeCategorySchema = z.enum(["FREIGHT", "SURCHARGE", "LOCAL", "DOCUMENT"]);
export const TariffModeSchema = z.enum(["FCL", "LCL", "BARGE", "RAIL", "AIR", "LTL", "FTL"]);
/** Modes priced per container/unit (equipment required on every line). */
export const CONTAINER_MODES = new Set(["FCL", "BARGE", "RAIL"]);
/** Road modes (P1b road): door-to-door, ends are addresses (places/postcodes.ts). */
export const ROAD_MODES: ReadonlySet<string> = new Set(["LTL", "FTL"]);

const nonNegDecimal = z.string().max(16).regex(/^\d{1,12}(\.\d{1,8})?$/, "non-negative decimal string (≤ 16 chars)");
const isoDate = IsoDateSchema;
const id = z.string().min(1).max(80).regex(/^[A-Za-z0-9._:-]+$/);
const LaneEndSchema = z.union([
  z.object({ unlocode: z.string().regex(/^[A-Z]{2}[A-Z2-9]{3}$/) }).strict(),
  z.object({ group: id }).strict(),
  z.object({ country: z.string().regex(/^[A-Z]{2}$/) }).strict(),
  z.object({ any: z.literal(true) }).strict(),
]);
/** Shared with the other strict loader (margin rules). */
export { id as IdSchema, nonNegDecimal as NonNegDecimalSchema, LaneEndSchema };
/** An AIR line end: one airport. */
const AirportEndSchema = z.object({ iata: z.string().regex(/^[A-Z]{3}$/) }).strict();
/** A road line end: one zone of the tariff's zone tables. */
const ZoneEndSchema = z.object({ zone: id }).strict();
const RateLineEndSchema = z.union([LaneEndSchema, AirportEndSchema, ZoneEndSchema]);

/** A quantity break of a weight-break freight charge: `rate` applies from `min_kg` chargeable kg. */
export const WeightBreakWireSchema = z.object({ min_kg: nonNegDecimal, rate: nonNegDecimal }).strict();

/** A road weight band as the source writes it: whole kg from–to (inclusive; `to_kg` omitted = open). */
export const WeightBandWireSchema = z.object({
  from_kg: nonNegDecimal,
  to_kg: nonNegDecimal.optional(),
  basis: z.enum(["PER_100KG", "PER_SHIPMENT"]),
  rate: nonNegDecimal,
}).strict();
export const BandPolicySchema = z.enum(["CARRIER_FLOOR"]);

/** An LTL line's chargeable-weight rule, as written (D1): exactly one volume factor. */
export const ChargeableWeightWireSchema = z.object({
  kg_per_m3: nonNegDecimal.optional(),
  dm3_per_kg: nonNegDecimal.optional(),
  kg_per_ldm: nonNegDecimal.optional(),
  ldm_width_m: nonNegDecimal.optional(),
  rounding: z.array(z.object({ up_to_kg: nonNegDecimal.optional(), step_kg: nonNegDecimal }).strict()).min(1).max(10).optional(),
  stack_max_height_cm: nonNegDecimal.optional(),
}).strict();
export const GroupageLimitsWireSchema = z.object({ max_cw_kg: nonNegDecimal, max_ldm: nonNegDecimal.optional() }).strict();
/** FTL only: what one truck takes (defaults: research R25). */
export const TruckWireSchema = z.object({
  max_payload_kg: nonNegDecimal.optional(),
  max_ldm: nonNegDecimal.optional(),
  ldm_width_m: nonNegDecimal.optional(),
  stack_max_height_cm: nonNegDecimal.optional(),
}).strict();
/** Road only: the largest piece the line carries (defaults: the trailer inside, R25). */
export const GaugeWireSchema = z.object({
  max_piece_length_cm: nonNegDecimal.optional(),
  max_piece_width_cm: nonNegDecimal.optional(),
  max_piece_height_cm: nonNegDecimal.optional(),
}).strict();

export const ChargeWireSchema = z.object({
  id,
  code: z.string().min(1).max(24),
  description: z.string().min(1).max(120),
  category: ChargeCategorySchema,
  basis: ChargeBasisSchema,
  /** Required except on a WEIGHT_BAND charge, whose rates are its bands'. */
  rate: nonNegDecimal.optional(),
  currency: z.string().length(3),
  min: nonNegDecimal.optional(),
  max: nonNegDecimal.optional(),
  percent_of: z.array(id).max(20).optional(),
  breaks: z.array(WeightBreakWireSchema).min(1).max(MAX_BREAKS_PER_CHARGE).optional(),
  /** WEIGHT_BAND only (road LTL freight). */
  bands: z.array(WeightBandWireSchema).min(1).max(MAX_BANDS_PER_CHARGE).optional(),
  band_policy: BandPolicySchema.optional(),
  /** FUEL_INDEX only: the diesel floater (pricing/fuel.ts). */
  fuel: FuelRuleWireSchema.optional(),
  /** Road lines only: whether the diesel floater applies to this charge (default: FREIGHT charges). */
  fuel_bearing: z.boolean().optional(),
  /** PER_100KG_ZONE only: the zone table the destination door is looked up in, and a rate per zone. */
  zone_table: id.optional(),
  zone_rates: z.record(id, nonNegDecimal).optional(),
}).strict();

export const RateLineWireSchema = z.object({
  id,
  offer_id: id,
  mode: TariffModeSchema,
  carrier: z.string().min(1).max(80),
  origin: RateLineEndSchema,
  destination: RateLineEndSchema,
  equipment: z.string().optional(),
  priority: z.number().int().min(-1000).max(1000),
  valid_from: isoDate.optional(),
  valid_to: isoDate.optional(),
  transit_days: z.number().int().min(0).max(365).optional(),
  /** AIR only: cm³ per kg of volume weight (default DEFAULT_VOLUME_DIVISOR). */
  volume_divisor: nonNegDecimal.optional(),
  /** AIR only: a higher weight break applies when its charge is lower (research R11; default true). */
  higher_break_rule: z.boolean().optional(),
  /** LTL only: the chargeable-weight rule and groupage limits (both required on LTL). */
  chargeable_weight: ChargeableWeightWireSchema.optional(),
  groupage_limits: GroupageLimitsWireSchema.optional(),
  truck: TruckWireSchema.optional(),
  gauge: GaugeWireSchema.optional(),
  price_kind: z.enum(["BUY", "SELL"]),
  charges: z.array(ChargeWireSchema).min(1).max(MAX_CHARGES_PER_LINE),
  source_ref: z.string().min(1).max(200),
}).strict();

export const TariffWireSchema = z.object({
  id,
  tenant_id: id,
  version: z.string().min(1).max(60),
  source: z.object({ kind: z.string().min(1).max(40), ref: z.string().min(1).max(200) }).strict(),
  valid_from: isoDate,
  valid_to: isoDate,
  port_groups: z.record(id, z.array(z.string().regex(/^[A-Z]{2}[A-Z2-9]{3}$/)).max(500)),
  /** Road: named postcode zone tables (places/zones.ts). */
  zone_tables: ZoneTablesWireSchema.optional(),
  lines: z.array(RateLineWireSchema).min(1).max(MAX_LINES_PER_TARIFF),
}).strict();

export type ChargeWire = z.infer<typeof ChargeWireSchema>;
export type RateLineWire = z.infer<typeof RateLineWireSchema>;
export type TariffWire = z.infer<typeof TariffWireSchema>;
export type ChargeBasis = z.infer<typeof ChargeBasisSchema>;
export type ChargeCategory = z.infer<typeof ChargeCategorySchema>;
export type TariffMode = z.infer<typeof TariffModeSchema>;

export interface WeightBreak {
  min_kg: Dec;
  rate: Dec;
}

/** A road weight band, half-open internally: [from_kg, below_kg); `to_kg` is the source's inclusive top
 *  (the weight whose amount is the next band's floor); both null on an open last band. */
export interface WeightBand {
  from_kg: Dec;
  to_kg: Dec | null;
  below_kg: Dec | null;
  basis: "PER_100KG" | "PER_SHIPMENT";
  rate: Dec;
}

export type { GroupageLimits };

export type ZoneEnd = { zone: string };
/** A rate line end: a lane end, an airport (AIR) or a zone (road). */
export type RateLineEnd = LaneEnd | ZoneEnd;

export interface ChargeDef {
  id: string;
  code: string;
  description: string;
  category: ChargeCategory;
  basis: ChargeBasis;
  /** The charge's rate; 0 on a WEIGHT_BAND charge (its rates are its bands'). */
  rate: Dec;
  currency: Currency;
  min: Money | null;
  max: Money | null;
  percent_of: string[];
  /** Weight breaks above N (strictly increasing minimums, non-increasing rates); empty unless this is a
   *  weight-break freight charge. */
  breaks: WeightBreak[];
  /** WEIGHT_BAND only (contiguous, from 0 kg); empty otherwise. */
  bands: WeightBand[];
  band_policy: "CARRIER_FLOOR" | null;
  /** FUEL_INDEX only. */
  fuel: FuelRule | null;
  /** Road lines: whether the line's FUEL_INDEX charge applies to this one; false elsewhere. */
  fuel_bearing: boolean;
  /** PER_100KG_ZONE only: € (charge currency) per 100 kg chargeable weight by destination zone. */
  zone_rates: { table: string; rates: Readonly<Record<string, Dec>> } | null;
  /** Canonical JSON of the wire charge — used for whole-definition equality across composed lines. */
  canonical: string;
}

export interface RateLine {
  id: string;
  offer_id: string;
  mode: TariffMode;
  carrier: string;
  origin: RateLineEnd;
  destination: RateLineEnd;
  equipment: IsoType | null;
  priority: number;
  valid_from: string;
  valid_to: string;
  transit_days: number | null;
  /** AIR: cm³ per kg (the stated value or DEFAULT_VOLUME_DIVISOR); null for other modes. */
  volume_divisor: Dec | null;
  /** AIR: the higher-weight-break rule (default true); null for other modes. */
  higher_break_rule: boolean | null;
  /** LTL: the chargeable-weight rule (defaults spelt out) and groupage limits; null for other modes. */
  road_cw: RoadCwRule | null;
  groupage_limits: GroupageLimits | null;
  /** FTL: what the truck takes; null for other modes. */
  truck: TruckCapacity | null;
  /** Road lines: the largest piece carried; null for other modes. */
  gauge: Gauge | null;
  price_kind: "BUY" | "SELL";
  /** Charges in evaluation order (PCT_OF after everything it references). */
  charges: ChargeDef[];
  source_ref: string;
}

export interface Tariff {
  id: string;
  tenant_id: string;
  version: string;
  source: { kind: string; ref: string };
  valid_from: string;
  valid_to: string;
  port_groups: PortGroups;
  /** Road zone tables by id, and every zone by its (tariff-unique) id; empty for sea and air tariffs. */
  zone_tables: Readonly<Record<string, ZoneTable>>;
  zones: Readonly<Record<string, Zone>>;
  lines: RateLine[];
  content_hash: string;
}

export type LoadResult = { ok: true; tariff: Tariff } | { ok: false; errors: string[] };

/** Canonical decimal spelling ("1000.00" and "001000" → "1000") so semantics, not formatting, hash. */
const canonDec = (s: string | undefined): string | undefined => (s === undefined ? undefined : Dec.parse(s).toString());
const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
/** Road defaults spelt out: whether a charge is fuel-bearing (FREIGHT by default). */
export const isFuelBearing = (c: Pick<ChargeWire, "fuel_bearing" | "category" | "basis">): boolean =>
  c.basis !== "FUEL_INDEX" && (c.fuel_bearing ?? c.category === "FREIGHT");

function canonicalFuel(f: NonNullable<ChargeWire["fuel"]>): Record<string, unknown> {
  const r = f.rule;
  const rule = r.kind === "TABLE"
    ? {
        ...r, resolution: canonDec(r.resolution),
        rows: r.rows.map((x) => ({ from: canonDec(x.from), to: canonDec(x.to), pct: canonDec(x.pct) })),
      }
    : {
        ...r, base_index: canonDec(r.base_index), increment_pct: canonDec(r.increment_pct),
        start_pct: canonDec(r.start_pct), step_pct: canonDec(r.step_pct),
      };
  return { ...f, max_age_days: f.max_age_days ?? DEFAULT_FUEL_MAX_AGE_DAYS, rule };
}

/** `road`: the charge is on a road line, whose fuel-bearing default is spelt out (other modes carry no
 *  road fields — validated — so their canonical form is unchanged). */
function canonicalCharge(c: ChargeWire, road: boolean): Record<string, unknown> {
  const banded = c.bands
    ? {
        bands: c.bands.map((b) => ({ ...b, from_kg: canonDec(b.from_kg), to_kg: canonDec(b.to_kg), rate: canonDec(b.rate) })),
        band_policy: c.band_policy ?? "CARRIER_FLOOR",
      }
    : {};
  return {
    ...c, rate: canonDec(c.rate), min: canonDec(c.min), max: canonDec(c.max),
    percent_of: c.percent_of ? [...c.percent_of].sort() : undefined,
    breaks: c.breaks?.map((b) => ({ min_kg: canonDec(b.min_kg), rate: canonDec(b.rate) })),
    ...banded,
    fuel: c.fuel ? canonicalFuel(c.fuel) : undefined,
    fuel_bearing: road ? isFuelBearing(c) : undefined,
    zone_rates: c.zone_rates ? Object.fromEntries(Object.entries(c.zone_rates).map(([z, r]) => [z, canonDec(r)])) : undefined,
  };
}
/** AIR and road defaults are spelt out so an explicit default and an omitted one hash alike; other modes
 *  carry no air or road fields (validated), so their canonical form — and hash — is what it was before. */
function canonicalLine(l: RateLineWire): Record<string, unknown> {
  const air = l.mode === "AIR"
    ? { volume_divisor: canonDec(l.volume_divisor ?? DEFAULT_VOLUME_DIVISOR), higher_break_rule: l.higher_break_rule ?? true }
    : {};
  const cw = l.chargeable_weight;
  const road = cw
    ? {
        chargeable_weight: {
          kg_per_m3: canonDec(cw.kg_per_m3), dm3_per_kg: canonDec(cw.dm3_per_kg), kg_per_ldm: canonDec(cw.kg_per_ldm),
          ldm_width_m: canonDec(cw.ldm_width_m ?? DEFAULT_LDM_WIDTH_M),
          rounding: (cw.rounding ?? [{ step_kg: DEFAULT_WEIGHT_STEP_KG }])
            .map((s) => ({ up_to_kg: canonDec(s.up_to_kg), step_kg: canonDec(s.step_kg) })),
          stack_max_height_cm: canonDec(cw.stack_max_height_cm ?? DEFAULT_STACK_MAX_HEIGHT_CM),
        },
      }
    : {};
  const g = l.groupage_limits;
  const limits = g ? { groupage_limits: { max_cw_kg: canonDec(g.max_cw_kg), max_ldm: canonDec(g.max_ldm) } } : {};
  const onRoad = ROAD_MODES.has(l.mode);
  const fits = onRoad
    ? {
        gauge: canonDecs({ ...DEFAULT_GAUGE, ...l.gauge }),
        ...(l.mode === "FTL" ? { truck: canonDecs({ ...TRUCK_DEFAULTS, ...l.truck }) } : {}),
      }
    : {};
  return { ...l, ...air, ...road, ...limits, ...fits, charges: [...l.charges].sort(byId).map((c) => canonicalCharge(c, onRoad)) };
}
/** Zone tables in canonical order: zones by id, prefixes and ranges sorted. */
function canonicalZones(tables: NonNullable<TariffWire["zone_tables"]>): Record<string, unknown> {
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return Object.fromEntries(
    Object.entries(tables).map(([t, zones]) => [
      t,
      [...zones].sort(byId).map((z) => ({
        ...z,
        prefixes: z.prefixes ? [...z.prefixes].sort(cmp) : undefined,
        ranges: z.ranges ? [...z.ranges].sort((a, b) => cmp(a.from, b.from) || cmp(a.to, b.to)) : undefined,
      })),
    ]),
  );
}

/** JSON with object keys sorted recursively — the basis of every hash and equality check. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") {
    const entries = Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, x]) => `${JSON.stringify(k)}:${canonicalJson(x)}`).join(",")}}`;
  }
  return JSON.stringify(v);
}

const LCL_ONLY = new Set<ChargeBasis>(["PER_WM", "PER_CBM", "PER_TON"]);
/** Charged once per shipment (offer), not per equipment line. */
export const SHIPMENT_LEVEL = new Set<ChargeBasis>(["PER_SHIPMENT", "PER_BL"]);
const FCL_ONLY = new Set<ChargeBasis>(["PER_CONTAINER", "PER_TEU"]);
const AIR_ONLY = new Set<ChargeBasis>(["PER_KG_CHARGEABLE", "PER_KG_GROSS"]);
/** Container, W/M and B/L bases have no meaning on an air waybill (per-AWB fees are PER_SHIPMENT), nor
 *  on a road consignment note. */
const NOT_AIR = new Set<ChargeBasis>([...FCL_ONLY, ...LCL_ONLY, "PER_BL"]);
const NOT_ROAD = NOT_AIR;
/** The basis valid on one mode only. */
const ONE_MODE: Partial<Record<ChargeBasis, TariffMode>> = { WEIGHT_BAND: "LTL", PER_TRUCK: "FTL", PER_100KG_ZONE: "LTL" };
/** Bases valid on road lines only. */
const ROAD_ONLY = new Set<ChargeBasis>(["FUEL_INDEX"]);
/** Bases whose rates live elsewhere on the charge (bands, fuel rule, zone rates): they must not set `rate`. */
const RATELESS = new Set<ChargeBasis>(["WEIGHT_BAND", "FUEL_INDEX", "PER_100KG_ZONE"]);

const isWhole = (d: Dec): boolean => d.round(0, "FLOOR").cmp(d) === 0;

/** An FTL line's truck with every default spelt out (research R25). */
const TRUCK_DEFAULTS = { ...DEFAULT_TRUCK, ldm_width_m: DEFAULT_LDM_WIDTH_M, stack_max_height_cm: DEFAULT_STACK_MAX_HEIGHT_CM };

const canonDecs = (o: Record<string, string | undefined>): Record<string, string | undefined> =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, canonDec(v)]));

/** A positive decimal or a named load error. */
function positiveDec(at: string, name: string, v: string, errors: string[]): Dec {
  const d = Dec.parse(v);
  if (d.isZero()) errors.push(`${at}: ${name} must be > 0`);
  return d;
}

/** A road line's gauge and, on FTL, its truck, with their defaults (R25), validated. */
function loadFits(l: RateLineWire, errors: string[]): { gauge: Gauge | null; truck: TruckCapacity | null } {
  const at = `${l.mode} line '${l.id}'`;
  if (!ROAD_MODES.has(l.mode)) {
    if (l.gauge !== undefined) errors.push(`${at}: gauge is only valid on road lines`);
    if (l.truck !== undefined) errors.push(`${at}: truck is only valid on FTL lines`);
    return { gauge: null, truck: null };
  }
  if (l.mode !== "FTL" && l.truck !== undefined) errors.push(`${at}: truck is only valid on FTL lines`);
  const g = { ...DEFAULT_GAUGE, ...l.gauge };
  const gauge = {
    max_piece_length_cm: positiveDec(at, "max_piece_length_cm", g.max_piece_length_cm, errors),
    max_piece_width_cm: positiveDec(at, "max_piece_width_cm", g.max_piece_width_cm, errors),
    max_piece_height_cm: positiveDec(at, "max_piece_height_cm", g.max_piece_height_cm, errors),
  };
  if (l.mode !== "FTL") return { gauge, truck: null };
  const t = { ...TRUCK_DEFAULTS, ...l.truck };
  const truck = {
    max_payload_kg: positiveDec(at, "max_payload_kg", t.max_payload_kg, errors),
    max_ldm: positiveDec(at, "max_ldm", t.max_ldm, errors),
    ldm_width_m: positiveDec(at, "ldm_width_m", t.ldm_width_m, errors),
    stack_max_height_cm: positiveDec(at, "stack_max_height_cm", t.stack_max_height_cm, errors),
    stack_headroom_cm: gauge.max_piece_height_cm,
  };
  return { gauge, truck };
}

/** An LTL line's chargeable-weight rule with its defaults (2.4 m, whole kg up, 160 cm stacks), validated;
 *  a two-high stack must fit under the line's gauge height (`headroomCm`). */
function loadCwRule(lineId: string, w: NonNullable<RateLineWire["chargeable_weight"]>, headroomCm: Dec, errors: string[]): RoadCwRule | null {
  const at = `LTL line '${lineId}'`;
  const positive = (v: string, name: string): Dec => {
    const d = Dec.parse(v);
    if (d.isZero()) errors.push(`${at}: ${name} must be > 0`);
    return d;
  };
  if ((w.kg_per_m3 === undefined) === (w.dm3_per_kg === undefined)) {
    errors.push(`${at}: chargeable_weight needs exactly one of kg_per_m3 and dm3_per_kg`);
    return null;
  }
  const volume = w.kg_per_m3 !== undefined
    ? { kg_per_m3: positive(w.kg_per_m3, "kg_per_m3") }
    : { dm3_per_kg: positive(w.dm3_per_kg!, "dm3_per_kg") };
  const rounding: WeightStep[] = (w.rounding ?? [{ step_kg: DEFAULT_WEIGHT_STEP_KG }])
    .map((s) => ({ up_to_kg: s.up_to_kg === undefined ? null : Dec.parse(s.up_to_kg), step_kg: Dec.parse(s.step_kg) }));
  for (const [i, s] of rounding.entries()) {
    if (s.step_kg.isZero() || !isWhole(s.step_kg)) errors.push(`${at}: weight steps must be whole kg > 0 (${s.step_kg})`);
    const last = i === rounding.length - 1;
    if (last && s.up_to_kg !== null) errors.push(`${at}: the last weight step must have no up_to_kg`);
    if (!last && s.up_to_kg === null) errors.push(`${at}: only the last weight step may have no up_to_kg`);
    const prev = rounding[i - 1]?.up_to_kg;
    if (prev && s.up_to_kg && s.up_to_kg.cmp(prev) <= 0) {
      errors.push(`${at}: weight step limits must be ascending (${s.up_to_kg} after ${prev})`);
    }
  }
  return {
    volume,
    kg_per_ldm: w.kg_per_ldm === undefined ? null : positive(w.kg_per_ldm, "kg_per_ldm"),
    ldm_width_m: positive(w.ldm_width_m ?? DEFAULT_LDM_WIDTH_M, "ldm_width_m"),
    rounding,
    stack_max_height_cm: positive(w.stack_max_height_cm ?? DEFAULT_STACK_MAX_HEIGHT_CM, "stack_max_height_cm"),
    stack_headroom_cm: headroomCm,
  };
}

/** D5: whole-kg source bands [from, to] → [from, to + 1), contiguous from 0; a gap or an overlap fails. */
function loadBands(at: string, wire: NonNullable<ChargeWire["bands"]>, errors: string[]): WeightBand[] {
  const bands: WeightBand[] = [];
  for (const [i, b] of wire.entries()) {
    const from = Dec.parse(b.from_kg);
    const to = b.to_kg === undefined ? null : Dec.parse(b.to_kg);
    if (!isWhole(from) || (to && !isWhole(to))) errors.push(`${at}: weight band bounds must be whole kg (${b.from_kg}–${b.to_kg ?? ""})`);
    if (to && to.cmp(from) < 0) errors.push(`${at}: weight band ${b.from_kg}–${b.to_kg} ends before it starts`);
    if (to === null && i < wire.length - 1) errors.push(`${at}: only the last weight band may be open-ended`);
    if (i === 0 && !from.isZero()) errors.push(`${at}: the first weight band must start at 0 kg`);
    const prev = bands[i - 1];
    if (prev?.below_kg && prev.to_kg) {
      const c = from.cmp(prev.below_kg);
      if (c > 0) errors.push(`${at}: weight bands leave a gap between ${prev.to_kg} and ${from} kg`);
      if (c < 0) errors.push(`${at}: weight bands overlap at ${from} kg`);
    }
    bands.push({ from_kg: from, to_kg: to, below_kg: to ? to.add(Dec.ONE) : null, basis: b.basis, rate: Dec.parse(b.rate) });
  }
  return bands;
}

/** Topologically order charges so every PCT_OF follows what it references — and a FUEL_INDEX charge
 *  the line's fuel-bearing charges; report cycles. */
function orderCharges(lineId: string, charges: ChargeWire[], errors: string[], road: boolean): ChargeWire[] {
  const byId = new Map(charges.map((c) => [c.id, c]));
  const bearing = road ? charges.filter(isFuelBearing).map((c) => c.id) : [];
  const deps = (c: ChargeWire): string[] => c.percent_of ?? (c.basis === "FUEL_INDEX" ? bearing : []);
  const ordered: ChargeWire[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (c: ChargeWire): void => {
    if (state.get(c.id) === "done") return;
    if (state.get(c.id) === "visiting") {
      errors.push(`line '${lineId}': PCT_OF cycle through charge '${c.id}'`);
      return;
    }
    state.set(c.id, "visiting");
    for (const ref of deps(c)) {
      const dep = byId.get(ref);
      if (dep) visit(dep);
    }
    state.set(c.id, "done");
    ordered.push(c);
  };
  for (const c of charges) visit(c);
  return ordered;
}

/** A tariff's zone tables as loaded; `valid` false when they failed (then zone references are not
 *  checked again — the tables' own errors are already named). */
interface ZoneContext {
  valid: boolean;
  tables: Readonly<Record<string, ZoneTable>>;
  zones: Readonly<Record<string, Zone>>;
}

/**
 * A charge's road fields — weight bands, the fuel rule, fuel-bearing, zone rates — and the bases a line
 * may carry by mode: road lines refuse container, W/M, B/L and per-kg bases; WEIGHT_BAND and
 * PER_100KG_ZONE are LTL-only, PER_TRUCK FTL-only, FUEL_INDEX road-only; the rateless bases must not set
 * `rate` and every other basis must.
 */
type RoadChargeFields = Pick<ChargeDef, "bands" | "band_policy" | "fuel" | "fuel_bearing" | "zone_rates">;
type RoadLineFields = Pick<RateLine, "road_cw" | "groupage_limits" | "truck" | "gauge">;

function validateRoadCharge(c: ChargeWire, l: RateLineWire, zc: ZoneContext, errors: string[]): RoadChargeFields {
  const road = ROAD_MODES.has(l.mode);
  const at = `line '${l.id}' charge '${c.id}'`;
  const only = ONE_MODE[c.basis];
  if ((road && NOT_ROAD.has(c.basis)) || (only && only !== l.mode) || (!road && ROAD_ONLY.has(c.basis))) {
    errors.push(`${at}: ${c.basis} is not valid for ${l.mode}`);
  }
  if (RATELESS.has(c.basis) && c.rate !== undefined) {
    errors.push(`${at}: a ${c.basis} charge must not set rate (its rates are its bands, fuel rule or zone rates)`);
  }
  if (!RATELESS.has(c.basis) && c.rate === undefined) errors.push(`${at}: rate is required`);

  let bands: WeightBand[] = [];
  if (c.basis === "WEIGHT_BAND") {
    if (c.category !== "FREIGHT") errors.push(`${at}: a WEIGHT_BAND charge must be FREIGHT`);
    if (c.max !== undefined) errors.push(`${at}: a WEIGHT_BAND charge must not set max`);
    if (c.bands === undefined) errors.push(`${at}: a WEIGHT_BAND charge needs bands`);
    else bands = loadBands(at, c.bands, errors);
  } else if (c.bands !== undefined || c.band_policy !== undefined) {
    errors.push(`${at}: bands and band_policy are only valid on a WEIGHT_BAND charge`);
  }

  let fuel: FuelRule | null = null;
  if (c.basis === "FUEL_INDEX") {
    if (c.fuel === undefined) errors.push(`${at}: a FUEL_INDEX charge needs a fuel rule`);
    else fuel = loadFuelRule(at, c.fuel, errors);
    if (c.fuel_bearing === true) errors.push(`${at}: a FUEL_INDEX charge cannot be fuel-bearing itself`);
    // The % is the whole charge, so the % the customer reads holds on the freight it is of (final review).
    if (c.min !== undefined || c.max !== undefined) errors.push(`${at}: a FUEL_INDEX charge must not set min or max`);
  } else if (c.fuel !== undefined) {
    errors.push(`${at}: fuel is only valid on a FUEL_INDEX charge`);
  }
  if (!road && c.fuel_bearing !== undefined) errors.push(`${at}: fuel_bearing is only valid on road lines`);

  let zone_rates: ChargeDef["zone_rates"] = null;
  if (c.basis === "PER_100KG_ZONE") {
    const table = c.zone_table === undefined ? undefined : zc.tables[c.zone_table];
    if (!c.zone_table || !c.zone_rates) errors.push(`${at}: a PER_100KG_ZONE charge needs zone_table and zone_rates`);
    else if (!table) {
      if (zc.valid) errors.push(`${at}: unknown zone table '${c.zone_table}'`);
    } else {
      const rates = c.zone_rates;
      for (const z of table.zones) {
        if (!Object.hasOwn(rates, z.id)) errors.push(`${at}: no rate for zone '${z.id}' of zone table '${table.id}'`);
      }
      for (const z of Object.keys(rates)) {
        if (!table.zones.some((x) => x.id === z)) errors.push(`${at}: zone '${z}' is not in zone table '${table.id}'`);
      }
      zone_rates = { table: table.id, rates: Object.fromEntries(Object.entries(rates).map(([z, r]) => [z, Dec.parse(r)])) };
    }
  } else if (c.zone_table !== undefined || c.zone_rates !== undefined) {
    errors.push(`${at}: zone_table and zone_rates are only valid on a PER_100KG_ZONE charge`);
  }

  return {
    bands,
    band_policy: c.basis === "WEIGHT_BAND" ? (c.band_policy ?? "CARRIER_FLOOR") : null,
    fuel,
    fuel_bearing: road && isFuelBearing(c),
    zone_rates,
  };
}

/**
 * A rate line's road fields and the rules across its charges. Road lines need zone ends that exist;
 * an LTL line needs its chargeable-weight rule, groupage limits and exactly one WEIGHT_BAND freight
 * charge whose bands reach the limit; a floater needs fuel-bearing charges in its own currency, none of
 * them shipment-level; every road line has a gauge, an FTL line a truck. Sea and air lines must carry
 * none of it.
 */
function validateRoadLine(l: RateLineWire, charges: readonly ChargeDef[], zc: ZoneContext, errors: string[]): RoadLineFields {
  const road = ROAD_MODES.has(l.mode);
  const zoneEnds = ["zone" in l.origin, "zone" in l.destination];
  if (road && !zoneEnds.every(Boolean)) errors.push(`${l.mode} line '${l.id}' needs zone ends ({ zone })`);
  if (!road && zoneEnds.some(Boolean)) errors.push(`${l.mode} line '${l.id}': zone ends are only valid on road lines`);
  for (const end of [l.origin, l.destination]) {
    // Skipped when the zone tables themselves are invalid (already named).
    if ("zone" in end && zc.valid && !Object.hasOwn(zc.zones, end.zone)) errors.push(`line '${l.id}': unknown zone '${end.zone}'`);
  }

  const fits = loadFits(l, errors);
  let road_cw: RoadCwRule | null = null;
  let groupage_limits: GroupageLimits | null = null;
  if (l.mode === "LTL") {
    if (!l.chargeable_weight || !l.groupage_limits) errors.push(`LTL line '${l.id}' needs chargeable_weight and groupage_limits`);
    else {
      road_cw = loadCwRule(l.id, l.chargeable_weight, fits.gauge!.max_piece_height_cm, errors);
      const g = l.groupage_limits;
      groupage_limits = { max_cw_kg: Dec.parse(g.max_cw_kg), max_ldm: g.max_ldm === undefined ? null : Dec.parse(g.max_ldm) };
      if (groupage_limits.max_cw_kg.isZero() || groupage_limits.max_ldm?.isZero()) {
        errors.push(`LTL line '${l.id}': groupage limits must be > 0`);
      }
    }
    const banded = charges.filter((c) => c.basis === "WEIGHT_BAND" && c.category === "FREIGHT");
    if (banded.length !== 1) errors.push(`LTL line '${l.id}' needs exactly one WEIGHT_BAND freight charge (has ${banded.length})`);
    // The bands must reach the groupage limit, or a quotable weight would have no band.
    const top = banded[0]?.bands.at(-1)?.to_kg;
    if (top && groupage_limits && top.cmp(groupage_limits.max_cw_kg) < 0) {
      errors.push(`LTL line '${l.id}': weight bands end at ${top} kg, below the groupage limit of ${groupage_limits.max_cw_kg} kg`);
    }
  } else if (l.chargeable_weight !== undefined || l.groupage_limits !== undefined) {
    errors.push(`${l.mode} line '${l.id}' must not set chargeable_weight or groupage_limits`);
  }

  if (road) {
    const floaters = l.charges.filter((c) => c.basis === "FUEL_INDEX");
    if (floaters.length > 1) errors.push(`${l.mode} line '${l.id}' may have at most one FUEL_INDEX charge`);
    const bearing = l.charges.filter(isFuelBearing);
    for (const f of floaters) {
      if (bearing.length === 0) errors.push(`line '${l.id}' charge '${f.id}': the line has no fuel-bearing charge`);
      for (const b of bearing) {
        if (b.currency !== f.currency) {
          errors.push(`line '${l.id}' charge '${f.id}': fuel-bearing charge '${b.id}' must be in the same currency`);
        }
        // Shipment-level charges are charged once per offer, after the line's own charges (and the floater).
        if (SHIPMENT_LEVEL.has(b.basis)) errors.push(`line '${l.id}' charge '${b.id}': a shipment-level charge cannot be fuel-bearing`);
      }
    }
  }
  return { road_cw, groupage_limits, ...fits };
}

export function loadTariff(input: unknown): LoadResult {
  const parsed = TariffWireSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`) };
  }
  const w = parsed.data;
  const errors: string[] = [];
  if (w.valid_from > w.valid_to) errors.push(`tariff '${w.id}': valid_from after valid_to`);
  const zoneTables = loadZoneTables(w.zone_tables ?? {});
  if (!zoneTables.ok) errors.push(...zoneTables.errors);
  const zone_tables = Object.fromEntries(zoneTables.ok ? zoneTables.tables : []);
  const zones: Record<string, Zone> = Object.fromEntries(Object.values(zone_tables).flatMap((t) => t.zones.map((z) => [z.id, z] as const)));
  const zc: ZoneContext = { valid: zoneTables.ok, tables: zone_tables, zones };

  const lineIds = new Set<string>();
  const offerKinds = new Map<string, "BUY" | "SELL">();
  const lines: RateLine[] = [];

  for (const l of w.lines) {
    if (lineIds.has(l.id)) errors.push(`duplicate rate line id '${l.id}'`);
    lineIds.add(l.id);

    const vf = l.valid_from ?? w.valid_from;
    const vt = l.valid_to ?? w.valid_to;
    if (vf > vt) errors.push(`line '${l.id}': valid_from after valid_to`);
    if (vf < w.valid_from || vt > w.valid_to) errors.push(`line '${l.id}': validity outside the tariff's validity`);

    let equipment: IsoType | null = null;
    if (CONTAINER_MODES.has(l.mode)) {
      // Own keys only: `in` would accept Object.prototype names such as "toString" (close-out A7).
      if (!isIsoType(l.equipment)) errors.push(`${l.mode} line '${l.id}' needs a valid ISO 6346 equipment code`);
      else equipment = l.equipment;
    } else if (l.equipment !== undefined) {
      errors.push(`${l.mode} line '${l.id}' must not set equipment`);
    }

    const air = l.mode === "AIR";
    const airportEnds = ["iata" in l.origin, "iata" in l.destination];
    if (air && !airportEnds.every(Boolean)) errors.push(`AIR line '${l.id}' needs airport ends ({ iata })`);
    // The gate accepts listed airports only, so a line naming another code could never be quoted: it
    // fails at load (tariff_config_error) instead of asking customers for an airport (final review L1).
    for (const [side, end] of [["origin", l.origin], ["destination", l.destination]] as const) {
      if (air && "iata" in end && !isKnownAirport(end.iata)) {
        errors.push(`AIR line '${l.id}': ${side} airport '${end.iata}' is not a listed airport`);
      }
    }
    if (!air && airportEnds.some(Boolean)) errors.push(`${l.mode} line '${l.id}': airport ends are only valid on AIR lines`);
    let volume_divisor: Dec | null = null;
    if (air) {
      volume_divisor = Dec.parse(l.volume_divisor ?? DEFAULT_VOLUME_DIVISOR);
      if (volume_divisor.isZero()) errors.push(`AIR line '${l.id}': volume_divisor must be > 0`);
    } else if (l.volume_divisor !== undefined || l.higher_break_rule !== undefined) {
      errors.push(`${l.mode} line '${l.id}': volume_divisor and higher_break_rule are only valid on AIR lines`);
    }

    const road = ROAD_MODES.has(l.mode);

    const offerKey = `${l.carrier}\u0000${l.offer_id}`;
    const prevKind = offerKinds.get(offerKey);
    if (prevKind && prevKind !== l.price_kind) errors.push(`offer '${l.offer_id}' mixes BUY and SELL lines`);
    offerKinds.set(offerKey, l.price_kind);

    const chargeIds = new Set<string>();
    for (const c of l.charges) {
      if (chargeIds.has(c.id)) errors.push(`line '${l.id}': duplicate charge id '${c.id}'`);
      chargeIds.add(c.id);
    }

    const charges: ChargeDef[] = [];
    for (const c of orderCharges(l.id, l.charges, errors, road)) {
      const at = `line '${l.id}' charge '${c.id}'`;
      if (!isCurrency(c.currency)) {
        errors.push(`${at}: unsupported currency '${c.currency}'`);
        continue;
      }
      if (l.mode === "LCL" && FCL_ONLY.has(c.basis)) errors.push(`${at}: ${c.basis} is not valid for LCL`);
      if (CONTAINER_MODES.has(l.mode) && LCL_ONLY.has(c.basis)) errors.push(`${at}: ${c.basis} is not valid for ${l.mode}`);
      if (air && NOT_AIR.has(c.basis)) errors.push(`${at}: ${c.basis} is not valid for AIR`);
      if (!air && AIR_ONLY.has(c.basis)) errors.push(`${at}: ${c.basis} is not valid for ${l.mode}`);
      const roadFields = validateRoadCharge(c, l, zc, errors);
      const breaks: WeightBreak[] = (c.breaks ?? []).map((b) => ({ min_kg: Dec.parse(b.min_kg), rate: Dec.parse(b.rate) }));
      if (c.breaks !== undefined && (c.basis !== "PER_KG_CHARGEABLE" || c.category !== "FREIGHT")) {
        errors.push(`${at}: weight breaks are only valid on a PER_KG_CHARGEABLE FREIGHT charge`);
      }
      // A cap has no defined meaning next to M and the break selection (research: none seen).
      if (c.breaks !== undefined && c.max !== undefined) errors.push(`${at}: a weight-break charge must not set max`);
      // D5: the break minimum is inclusive and the min() selection is only safe on a monotonic tariff.
      let prev: WeightBreak = { min_kg: Dec.ZERO, rate: Dec.parse(c.rate ?? "0") };
      for (const [i, b] of breaks.entries()) {
        if (b.min_kg.cmp(prev.min_kg) <= 0) {
          const why = i === 0
            ? "break minimum must be > 0"
            : `break minimums must be strictly increasing (${b.min_kg} after ${prev.min_kg})`;
          errors.push(`${at}: ${why}`);
        }
        if (b.rate.cmp(prev.rate) > 0) {
          errors.push(`${at}: break rates are not monotonic (${b.rate} from ${b.min_kg} kg is above ${prev.rate})`);
        }
        prev = b;
      }
      if (c.basis === "PCT_OF") {
        if (!c.percent_of || c.percent_of.length === 0) errors.push(`${at}: PCT_OF needs percent_of`);
        else if (new Set(c.percent_of).size !== c.percent_of.length) errors.push(`${at}: duplicate percent_of reference`);
        for (const ref of c.percent_of ?? []) {
          const target = l.charges.find((x) => x.id === ref);
          if (!target) errors.push(`${at}: unknown charge '${ref}'`);
          else if (target.currency !== c.currency) errors.push(`${at}: PCT_OF base must be the same currency`);
          else if (SHIPMENT_LEVEL.has(target.basis)) errors.push(`${at}: PCT_OF may not reference shipment-level charge '${ref}'`);
        }
      } else if (c.percent_of !== undefined) {
        errors.push(`${at}: percent_of only allowed with PCT_OF`);
      }
      const clamp = (v: string | undefined, label: string): Money | null => {
        if (v === undefined) return null;
        try {
          return fromMajor(v, c.currency as Currency);
        } catch {
          errors.push(`${at}: ${label} '${v}' exceeds ${c.currency} precision (${CURRENCIES[c.currency as Currency].exponent} dp)`);
          return null;
        }
      };
      const min = clamp(c.min, "min");
      const max = clamp(c.max, "max");
      if (min && max && min.minor > max.minor) errors.push(`${at}: min > max`);
      charges.push({
        id: c.id,
        code: c.code,
        description: c.description,
        category: c.category,
        basis: c.basis,
        rate: Dec.parse(c.rate ?? "0"),
        currency: c.currency as Currency,
        min,
        max,
        percent_of: c.percent_of ?? [],
        breaks,
        ...roadFields,
        canonical: canonicalJson(canonicalCharge(c, road)),
      });
    }

    lines.push({
      id: l.id,
      offer_id: l.offer_id,
      mode: l.mode,
      carrier: l.carrier,
      origin: l.origin,
      destination: l.destination,
      equipment,
      priority: l.priority,
      valid_from: vf,
      valid_to: vt,
      transit_days: l.transit_days ?? null,
      volume_divisor,
      higher_break_rule: air ? (l.higher_break_rule ?? true) : null,
      ...validateRoadLine(l, charges, zc, errors),
      price_kind: l.price_kind,
      charges,
      source_ref: l.source_ref,
    });
  }

  for (const [group, members] of Object.entries(w.port_groups)) {
    if (new Set(members).size !== members.length) errors.push(`port group '${group}' has duplicate members`);
  }
  for (const l of w.lines) {
    for (const end of [l.origin, l.destination]) {
      // Own properties only: "toString" / "__proto__" are not port groups (review R1).
      if ("group" in end && !Object.hasOwn(w.port_groups, end.group)) errors.push(`line '${l.id}': unknown port group '${end.group}'`);
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  // Hash the SEMANTICS: unordered collections sorted, decimals in canonical spelling.
  const { lines: wireLines, port_groups, zone_tables: wireZones, ...header } = w;
  const canonGroups = Object.fromEntries(Object.entries(port_groups).map(([g, m]) => [g, [...m].sort()]));
  const canonLines = [...wireLines].sort(byId).map(canonicalLine);
  // Zone tables join the header only when present, so sea and air hashes are what they were.
  const zonesPart = wireZones ? { zone_tables: canonicalZones(wireZones) } : {};
  const content_hash = createHash("sha256")
    .update(canonicalJson({ header: { ...header, port_groups: canonGroups, ...zonesPart }, lines: canonLines }))
    .digest("hex");

  return {
    ok: true,
    tariff: {
      id: w.id,
      tenant_id: w.tenant_id,
      version: w.version,
      source: w.source,
      valid_from: w.valid_from,
      valid_to: w.valid_to,
      port_groups: w.port_groups,
      zone_tables,
      zones,
      lines,
      content_hash,
    },
  };
}

export type SnapshotResult = { ok: true; tariffs: Tariff[] } | { ok: false; errors: string[] };

/**
 * Load every tariff of one tenant's pricing snapshot and validate what only the whole snapshot can
 * show: unique tariff ids, unique rate-line ids across tariffs (receipts and match keys rely on it;
 * charge ids are unique per line, so rate_line_id + charge_id identifies a charge), and the carrier
 * bound.
 */
export function loadSnapshot(inputs: readonly unknown[]): SnapshotResult {
  const errors: string[] = [];
  const tariffs: Tariff[] = [];
  for (const [i, input] of inputs.entries()) {
    const r = loadTariff(input);
    if (r.ok) tariffs.push(r.tariff);
    else errors.push(...r.errors.map((e) => `tariff[${i}]: ${e}`));
  }
  errors.push(...crossTariffErrors(tariffs));
  return errors.length > 0 ? { ok: false, errors } : { ok: true, tariffs };
}

/** What one snapshot of several loaded tariffs must hold beyond each tariff's own load: unique tariff
 *  ids, unique rate line ids across the snapshot, at most MAX_CARRIERS_PER_SNAPSHOT carriers. Shared by
 *  loadSnapshot and by a source that combines snapshots (agents CompositeTariffSource). */
export function crossTariffErrors(tariffs: readonly Tariff[]): string[] {
  const errors: string[] = [];
  const tariffIds = new Set<string>();
  const lineIds = new Set<string>();
  const carriers = new Set<string>();
  for (const t of tariffs) {
    if (tariffIds.has(t.id)) errors.push(`duplicate tariff id '${t.id}' in snapshot`);
    tariffIds.add(t.id);
    for (const l of t.lines) {
      if (lineIds.has(l.id)) errors.push(`duplicate rate line id '${l.id}' across the snapshot`);
      lineIds.add(l.id);
      carriers.add(l.carrier);
    }
  }
  if (carriers.size > MAX_CARRIERS_PER_SNAPSHOT) {
    errors.push(`snapshot has ${carriers.size} carriers (max ${MAX_CARRIERS_PER_SNAPSHOT})`);
  }
  return errors;
}
