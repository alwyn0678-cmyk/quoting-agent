import { createHash } from "node:crypto";
import { z } from "zod";
import { Dec } from "../money/dec.js";
import { CURRENCIES, fromMajor, isCurrency, type Currency, type Money } from "../money/money.js";
import { isKnownAirport } from "../places/airports.js";
import { isIsoType, type IsoType } from "../places/equipment.js";
import type { LaneEnd, PortGroups } from "../places/places.js";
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
 */

export const MAX_LINES_PER_TARIFF = 5000;
export const MAX_CHARGES_PER_LINE = 50;
export const MAX_CARRIERS_PER_SNAPSHOT = 20;
export const MAX_BREAKS_PER_CHARGE = 20;
/** Volume divisor when an AIR line states none: 6000 cm³ per kg (research R3, D1). */
export const DEFAULT_VOLUME_DIVISOR = "6000";

export const ChargeBasisSchema = z.enum([
  "PER_CONTAINER", "PER_TEU", "PER_SHIPMENT", "PER_BL", "PER_WM", "PER_CBM", "PER_TON", "PCT_OF",
  "PER_KG_CHARGEABLE", "PER_KG_GROSS",
]);
export const ChargeCategorySchema = z.enum(["FREIGHT", "SURCHARGE", "LOCAL", "DOCUMENT"]);
export const TariffModeSchema = z.enum(["FCL", "LCL", "BARGE", "RAIL", "AIR"]);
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
const RateLineEndSchema = z.union([LaneEndSchema, AirportEndSchema]);

/** A quantity break of a weight-break freight charge: `rate` applies from `min_kg` chargeable kg. */
export const WeightBreakWireSchema = z.object({ min_kg: nonNegDecimal, rate: nonNegDecimal }).strict();

export const ChargeWireSchema = z.object({
  id,
  code: z.string().min(1).max(24),
  description: z.string().min(1).max(120),
  category: ChargeCategorySchema,
  basis: ChargeBasisSchema,
  rate: nonNegDecimal,
  currency: z.string().length(3),
  min: nonNegDecimal.optional(),
  max: nonNegDecimal.optional(),
  percent_of: z.array(id).max(20).optional(),
  breaks: z.array(WeightBreakWireSchema).min(1).max(MAX_BREAKS_PER_CHARGE).optional(),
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

export interface ChargeDef {
  id: string;
  code: string;
  description: string;
  category: ChargeCategory;
  basis: ChargeBasis;
  rate: Dec;
  currency: Currency;
  min: Money | null;
  max: Money | null;
  percent_of: string[];
  /** Weight breaks above N (strictly increasing minimums, non-increasing rates); empty unless this is a
   *  weight-break freight charge. */
  breaks: WeightBreak[];
  /** Canonical JSON of the wire charge — used for whole-definition equality across composed lines. */
  canonical: string;
}

export interface RateLine {
  id: string;
  offer_id: string;
  mode: TariffMode;
  carrier: string;
  origin: LaneEnd;
  destination: LaneEnd;
  equipment: IsoType | null;
  priority: number;
  valid_from: string;
  valid_to: string;
  transit_days: number | null;
  /** AIR: cm³ per kg (the stated value or DEFAULT_VOLUME_DIVISOR); null for other modes. */
  volume_divisor: Dec | null;
  /** AIR: the higher-weight-break rule (default true); null for other modes. */
  higher_break_rule: boolean | null;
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
  lines: RateLine[];
  content_hash: string;
}

export type LoadResult = { ok: true; tariff: Tariff } | { ok: false; errors: string[] };

/** Canonical decimal spelling ("1000.00" and "001000" → "1000") so semantics, not formatting, hash. */
const canonDec = (s: string | undefined): string | undefined => (s === undefined ? undefined : Dec.parse(s).toString());
const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
function canonicalCharge(c: ChargeWire): Record<string, unknown> {
  return {
    ...c, rate: canonDec(c.rate), min: canonDec(c.min), max: canonDec(c.max), percent_of: c.percent_of ? [...c.percent_of].sort() : undefined,
    breaks: c.breaks?.map((b) => ({ min_kg: canonDec(b.min_kg), rate: canonDec(b.rate) })),
  };
}
/** AIR defaults are spelt out so an explicit default and an omitted one hash alike; other modes carry
 *  no air fields (validated), so their canonical form — and hash — is what it was before AIR existed. */
function canonicalLine(l: RateLineWire): Record<string, unknown> {
  const air = l.mode === "AIR" ? { volume_divisor: canonDec(l.volume_divisor ?? DEFAULT_VOLUME_DIVISOR), higher_break_rule: l.higher_break_rule ?? true } : {};
  return { ...l, ...air, charges: [...l.charges].sort(byId).map(canonicalCharge) };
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
/** Container, W/M and B/L bases have no meaning on an air waybill (per-AWB fees are PER_SHIPMENT). */
const NOT_AIR = new Set<ChargeBasis>([...FCL_ONLY, ...LCL_ONLY, "PER_BL"]);

/** Topologically order charges so every PCT_OF follows what it references; report cycles. */
function orderCharges(lineId: string, charges: ChargeWire[], errors: string[]): ChargeWire[] {
  const byId = new Map(charges.map((c) => [c.id, c]));
  const ordered: ChargeWire[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (c: ChargeWire): void => {
    if (state.get(c.id) === "done") return;
    if (state.get(c.id) === "visiting") {
      errors.push(`line '${lineId}': PCT_OF cycle through charge '${c.id}'`);
      return;
    }
    state.set(c.id, "visiting");
    for (const ref of c.percent_of ?? []) {
      const dep = byId.get(ref);
      if (dep) visit(dep);
    }
    state.set(c.id, "done");
    ordered.push(c);
  };
  for (const c of charges) visit(c);
  return ordered;
}

export function loadTariff(input: unknown): LoadResult {
  const parsed = TariffWireSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`) };
  }
  const w = parsed.data;
  const errors: string[] = [];
  if (w.valid_from > w.valid_to) errors.push(`tariff '${w.id}': valid_from after valid_to`);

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
      if (air && "iata" in end && !isKnownAirport(end.iata)) errors.push(`AIR line '${l.id}': ${side} airport '${end.iata}' is not a listed airport`);
    }
    if (!air && airportEnds.some(Boolean)) errors.push(`${l.mode} line '${l.id}': airport ends are only valid on AIR lines`);
    let volume_divisor: Dec | null = null;
    if (air) {
      volume_divisor = Dec.parse(l.volume_divisor ?? DEFAULT_VOLUME_DIVISOR);
      if (volume_divisor.isZero()) errors.push(`AIR line '${l.id}': volume_divisor must be > 0`);
    } else if (l.volume_divisor !== undefined || l.higher_break_rule !== undefined) {
      errors.push(`${l.mode} line '${l.id}': volume_divisor and higher_break_rule are only valid on AIR lines`);
    }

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
    for (const c of orderCharges(l.id, l.charges, errors)) {
      if (!isCurrency(c.currency)) {
        errors.push(`line '${l.id}' charge '${c.id}': unsupported currency '${c.currency}'`);
        continue;
      }
      if (l.mode === "LCL" && FCL_ONLY.has(c.basis)) errors.push(`line '${l.id}' charge '${c.id}': ${c.basis} is not valid for LCL`);
      if (CONTAINER_MODES.has(l.mode) && LCL_ONLY.has(c.basis)) errors.push(`line '${l.id}' charge '${c.id}': ${c.basis} is not valid for ${l.mode}`);
      if (air && NOT_AIR.has(c.basis)) errors.push(`line '${l.id}' charge '${c.id}': ${c.basis} is not valid for AIR`);
      if (!air && AIR_ONLY.has(c.basis)) errors.push(`line '${l.id}' charge '${c.id}': ${c.basis} is not valid for ${l.mode}`);
      const breaks: WeightBreak[] = (c.breaks ?? []).map((b) => ({ min_kg: Dec.parse(b.min_kg), rate: Dec.parse(b.rate) }));
      if (c.breaks !== undefined && (c.basis !== "PER_KG_CHARGEABLE" || c.category !== "FREIGHT")) {
        errors.push(`line '${l.id}' charge '${c.id}': weight breaks are only valid on a PER_KG_CHARGEABLE FREIGHT charge`);
      }
      // A cap has no defined meaning next to M and the break selection (research: none seen).
      if (c.breaks !== undefined && c.max !== undefined) errors.push(`line '${l.id}' charge '${c.id}': a weight-break charge must not set max`);
      // D5: the break minimum is inclusive and the min() selection is only safe on a monotonic tariff.
      let prev: WeightBreak = { min_kg: Dec.ZERO, rate: Dec.parse(c.rate) };
      for (const [i, b] of breaks.entries()) {
        if (b.min_kg.cmp(prev.min_kg) <= 0) {
          errors.push(`line '${l.id}' charge '${c.id}': ${i === 0 ? "break minimum must be > 0" : `break minimums must be strictly increasing (${b.min_kg} after ${prev.min_kg})`}`);
        }
        if (b.rate.cmp(prev.rate) > 0) {
          errors.push(`line '${l.id}' charge '${c.id}': break rates are not monotonic (${b.rate} from ${b.min_kg} kg is above ${prev.rate})`);
        }
        prev = b;
      }
      if (c.basis === "PCT_OF") {
        if (!c.percent_of || c.percent_of.length === 0) errors.push(`line '${l.id}' charge '${c.id}': PCT_OF needs percent_of`);
        else if (new Set(c.percent_of).size !== c.percent_of.length) errors.push(`line '${l.id}' charge '${c.id}': duplicate percent_of reference`);
        for (const ref of c.percent_of ?? []) {
          const target = l.charges.find((x) => x.id === ref);
          if (!target) errors.push(`line '${l.id}' charge '${c.id}': unknown charge '${ref}'`);
          else if (target.currency !== c.currency) errors.push(`line '${l.id}' charge '${c.id}': PCT_OF base must be the same currency`);
          else if (SHIPMENT_LEVEL.has(target.basis)) errors.push(`line '${l.id}' charge '${c.id}': PCT_OF may not reference shipment-level charge '${ref}'`);
        }
      } else if (c.percent_of !== undefined) {
        errors.push(`line '${l.id}' charge '${c.id}': percent_of only allowed with PCT_OF`);
      }
      const clamp = (v: string | undefined, label: string): Money | null => {
        if (v === undefined) return null;
        try {
          return fromMajor(v, c.currency as Currency);
        } catch {
          errors.push(`line '${l.id}' charge '${c.id}': ${label} '${v}' exceeds ${c.currency} precision (${CURRENCIES[c.currency as Currency].exponent} dp)`);
          return null;
        }
      };
      const min = clamp(c.min, "min");
      const max = clamp(c.max, "max");
      if (min && max && min.minor > max.minor) errors.push(`line '${l.id}' charge '${c.id}': min > max`);
      charges.push({
        id: c.id,
        code: c.code,
        description: c.description,
        category: c.category,
        basis: c.basis,
        rate: Dec.parse(c.rate),
        currency: c.currency as Currency,
        min,
        max,
        percent_of: c.percent_of ?? [],
        breaks,
        canonical: canonicalJson(canonicalCharge(c)),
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
  const { lines: wireLines, port_groups, ...header } = w;
  const canonGroups = Object.fromEntries(Object.entries(port_groups).map(([g, m]) => [g, [...m].sort()]));
  const canonLines = [...wireLines].sort(byId).map(canonicalLine);
  const content_hash = createHash("sha256")
    .update(canonicalJson({ header: { ...header, port_groups: canonGroups }, lines: canonLines }))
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
  return errors.length > 0 ? { ok: false, errors } : { ok: true, tariffs };
}
