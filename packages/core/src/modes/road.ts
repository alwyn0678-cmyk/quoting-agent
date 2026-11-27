import { Dec } from "../money/dec.js";
import type { NormalizedCargo, NormalizedPiece } from "../request/normalize.js";

/**
 * Road (groupage / LTL) chargeable weight (P1b road, design §3; research R1, R4–R6, R8, R9, D1–D4;
 * ASSUMPTIONS.md L12–L18). Pure and exact:
 *   CW = max(actual weight, volume weight, loading-metre weight), then up to the tariff's weight step.
 * The factors are the rate line's, stored as written (D1): kg per m³, or a divisor in dm³ per kg (W3:
 * 864 dm³ ÷ 3.5 = 246.857 → 247 kg; 286 kg/m³ would give 248). Loading metres = Σ floor footprint ÷ the
 * trailer width (default 2.4 m, R5); stackable pieces share floor space two-high (DHL-NL "multiples of
 * 2": footprint × ⌈qty ÷ 2⌉ per piece line), others take footprint × qty. A stated total volume alone
 * has no footprint, so no loading-metre term.
 * A piece taller than the line's stack height (default 160 cm, DHL-NO) is never stacked, whatever the
 * request says, and neither is one whose two-high stack would not fit under the line's gauge height
 * (default 260 cm, the trailer inside: four 150 cm crates take four floor places) — that errs toward more
 * loading metres, never fewer.
 * Stackability is never guessed (D2): when a piece's is unknown and the line has a loading-metre term,
 * CW is computed both ways; equal → that CW (recorded as unknown), different → the caller must ask.
 * What fits is decided the same way (review A): groupage limits and a truck's payload and loading metres
 * are checked on both branches — over either way is too large, a difference is a question. A piece over
 * the line's gauge (default: the trailer inside, R25) is too large for the line.
 * The divisions (÷ divisor, ÷ width) are rounded UP at 6 dp; every weight step is a whole multiple of
 * 10⁻⁶ kg in practice, so rounding the max up to its step gives exactly the exact CW's result.
 */

/** One weight step (D4): weights up to `up_to_kg` (inclusive; null = above every other step) go up to
 *  the next multiple of `step_kg`. */
export interface WeightStep {
  up_to_kg: Dec | null;
  step_kg: Dec;
}

/** A rate line's chargeable-weight rule (tariff data, D1). */
export interface RoadCwRule {
  volume: { kg_per_m3: Dec } | { dm3_per_kg: Dec };
  /** kg per loading metre; null when the tariff has no loading-metre term (e.g. W5). */
  kg_per_ldm: Dec | null;
  /** Trailer width in m that one loading metre is measured on. */
  ldm_width_m: Dec;
  /** Ascending limits, the last without one (validated at tariff load). */
  rounding: WeightStep[];
  /** A piece taller than this is never stacked (cm). */
  stack_max_height_cm: Dec;
  /** Two stacked pieces must fit under this (cm): the line's gauge height, set at tariff load. */
  stack_headroom_cm: Dec;
}

/** An LTL line's groupage limits (R10). */
export interface GroupageLimits {
  max_cw_kg: Dec;
  max_ldm: Dec | null;
}

/** What one FTL truck takes (R25 defaults: DHL-NL trailer). */
export interface TruckCapacity {
  max_payload_kg: Dec;
  max_ldm: Dec;
  ldm_width_m: Dec;
  stack_max_height_cm: Dec;
  /** The line's gauge height, as on RoadCwRule. */
  stack_headroom_cm: Dec;
}

/** When pieces may stack two-high: no taller than the stack height, and two of them under the headroom. */
type StackLimits = Pick<RoadCwRule, "stack_max_height_cm" | "stack_headroom_cm">;

/** The largest piece a road line carries (R25 defaults: the trailer inside). */
export interface Gauge {
  max_piece_length_cm: Dec;
  max_piece_width_cm: Dec;
  max_piece_height_cm: Dec;
}

export const DEFAULT_LDM_WIDTH_M = "2.4";
/** DHL-NO: stackable below 160 cm (research R8, W4). */
export const DEFAULT_STACK_MAX_HEIGHT_CM = "160";
/** R25 (DHL-NL): 24,000 kg, 13.6 loading metres; inside 13.60 × 2.45 × 2.60 m (the 2.45 m width of
 *  DHL-NO's trailer, the narrower of the two). */
export const DEFAULT_TRUCK = { max_payload_kg: "24000", max_ldm: "13.6" } as const;
export const DEFAULT_GAUGE = { max_piece_length_cm: "1360", max_piece_width_cm: "245", max_piece_height_cm: "260" } as const;
/** D4: when the tariff states no rounding, whole kg up. */
export const DEFAULT_WEIGHT_STEP_KG = "1";

export interface RoadQuantities {
  /** Σ actual weight, exact kg. */
  actual_kg: Dec;
  /** Σ piece volumes (or the stated volume), exact m³. */
  volume_m3: Dec;
  volume_kg: Dec;
  /** Σ floor footprint in m² (stacking applied); null without pieces. */
  floor_m2: Dec | null;
  /** Loading metres (floor ÷ width, up at 6 dp); null without pieces. */
  ldm: Dec | null;
  /** Loading-metre weight; null when there is no loading-metre term. */
  ldm_kg: Dec | null;
  /** max(actual, volume, ldm) up to the weight step. */
  chargeable_kg: Dec;
  /** STATED: every piece says; NOT_USED: no loading-metre term, so it cannot matter; UNKNOWN_SAME_BOTH_WAYS:
   *  unknown, but CW is the same stacked or not (the figures are the not-stacked ones). */
  stackability: "STATED" | "NOT_USED" | "UNKNOWN_SAME_BOTH_WAYS";
}

export type RoadCw =
  | { kind: "cw"; road: RoadQuantities }
  | { kind: "stackability_decisive"; if_stackable_kg: Dec; if_not_stackable_kg: Dec };

const SCALE = 6;
const DM3_PER_M3 = Dec.parse("1000");
const M3_PER_CFT = Dec.parse("0.028316846592");

/** Up to the weight step whose limit `kg` does not exceed (D4). */
export function roundWeight(kg: Dec, steps: readonly WeightStep[]): Dec {
  const step = steps.find((s) => s.up_to_kg === null || kg.cmp(s.up_to_kg) <= 0);
  if (!step) throw new Error("internal: weight steps without an open last step");
  return Dec.divRound(kg, step.step_kg, 0, "CEILING").mul(step.step_kg).trimmed();
}

const sum = (ds: Dec[]): Dec => ds.reduce((acc, x) => acc.add(x), Dec.ZERO);
/** x ÷ 10^places, exact (a shift of the decimal point). */
const shift = (x: Dec, places: number): Dec => Dec.of(x.coef, x.scale + places).trimmed();

function volumeM3(cargo: NormalizedCargo): Dec {
  if (cargo.pieces.length > 0) {
    return shift(sum(cargo.pieces.map((p) => p.length_cm.mul(p.width_cm).mul(p.height_cm).mul(Dec.fromInt(p.qty)))), 6); // cm³ → m³
  }
  const stated = cargo.stated_volume;
  if (!stated) throw new Error("road chargeable weight needs a volume (gate first)");
  return (stated.unit === "cft" ? stated.value.mul(M3_PER_CFT) : stated.value).trimmed();
}

const TWO = Dec.fromInt(2);

/** Floor places a piece line takes: two-high when it stacks (stated or assumed) and fits two-high. */
function places(p: NormalizedPiece, limits: StackLimits, unknownStacks: boolean): Dec {
  const fitsTwoHigh = p.height_cm.cmp(limits.stack_max_height_cm) <= 0 && p.height_cm.mul(TWO).cmp(limits.stack_headroom_cm) <= 0;
  const stacks = fitsTwoHigh && (p.stackable ?? unknownStacks);
  return Dec.fromInt(stacks ? Math.ceil(p.qty / 2) : p.qty);
}

function floorM2(pieces: readonly NormalizedPiece[], limits: StackLimits, unknownStacks: boolean): Dec {
  return shift(sum(pieces.map((p) => p.length_cm.mul(p.width_cm).mul(places(p, limits, unknownStacks)))), 4); // cm² → m²
}

const ldmOf = (floor: Dec, width: Dec): Dec => Dec.divRound(floor, width, SCALE, "CEILING").trimmed();

function weigh(cargo: NormalizedCargo, rule: RoadCwRule, unknownStacks: boolean): Omit<RoadQuantities, "stackability"> {
  if (cargo.weight_kg_exact === null) throw new Error("road chargeable weight needs a weight (gate first)");
  const actual_kg = cargo.weight_kg_exact.trimmed();
  const volume_m3 = volumeM3(cargo);
  const volume_kg = "kg_per_m3" in rule.volume
    ? volume_m3.mul(rule.volume.kg_per_m3).trimmed()
    : Dec.divRound(volume_m3.mul(DM3_PER_M3), rule.volume.dm3_per_kg, SCALE, "CEILING").trimmed();
  const floor_m2 = cargo.pieces.length > 0 ? floorM2(cargo.pieces, rule, unknownStacks) : null;
  const ldm = floor_m2 === null ? null : ldmOf(floor_m2, rule.ldm_width_m);
  const ldm_kg = floor_m2 === null || rule.kg_per_ldm === null
    ? null
    : Dec.divRound(floor_m2.mul(rule.kg_per_ldm), rule.ldm_width_m, SCALE, "CEILING").trimmed();
  const heaviest = [volume_kg, ...(ldm_kg ? [ldm_kg] : [])].reduce((a, b) => a.max(b), actual_kg);
  return { actual_kg, volume_m3, volume_kg, floor_m2, ldm, ldm_kg, chargeable_kg: roundWeight(heaviest, rule.rounding) };
}

/** The chargeable weight on each stackability branch: one when nothing is unknown (or cannot matter),
 *  two (stacked, not stacked) otherwise. */
type Branches = { kind: "one"; road: RoadQuantities } | { kind: "two"; stacked: RoadQuantities; not_stacked: RoadQuantities };

function branches(cargo: NormalizedCargo, rule: RoadCwRule): Branches {
  const usesFloor = rule.kg_per_ldm !== null && cargo.pieces.length > 0;
  if (!usesFloor) return { kind: "one", road: { ...weigh(cargo, rule, false), stackability: "NOT_USED" } };
  if (cargo.pieces.every((p) => p.stackable !== null)) {
    return { kind: "one", road: { ...weigh(cargo, rule, false), stackability: "STATED" } };
  }
  const unknown = "UNKNOWN_SAME_BOTH_WAYS" as const;
  return {
    kind: "two",
    stacked: { ...weigh(cargo, rule, true), stackability: unknown },
    not_stacked: { ...weigh(cargo, rule, false), stackability: unknown },
  };
}

export function roadChargeableWeight(cargo: NormalizedCargo, rule: RoadCwRule): RoadCw {
  const b = branches(cargo, rule);
  if (b.kind === "one") return { kind: "cw", road: b.road };
  if (b.stacked.chargeable_kg.cmp(b.not_stacked.chargeable_kg) !== 0) {
    return { kind: "stackability_decisive", if_stackable_kg: b.stacked.chargeable_kg, if_not_stackable_kg: b.not_stacked.chargeable_kg };
  }
  return { kind: "cw", road: b.not_stacked };
}

const withinGroupage = (r: RoadQuantities, l: GroupageLimits): boolean =>
  r.chargeable_kg.cmp(l.max_cw_kg) <= 0 && (l.max_ldm === null || r.ldm === null || r.ldm.cmp(l.max_ldm) <= 0);

/** An LTL line's verdict on the cargo: priced on one chargeable weight, a stackability question (it
 *  changes the weight, or whether the limits are met), or over the groupage limits — then with the
 *  most favourable (stacked) figures. */
export type GroupageLoad =
  | { kind: "fits"; road: RoadQuantities }
  | { kind: "ask_stackable"; because: "weight" | "limits"; stacked: RoadQuantities; not_stacked: RoadQuantities }
  | { kind: "over_limits"; road: RoadQuantities };

export function groupageLoad(cargo: NormalizedCargo, rule: RoadCwRule, limits: GroupageLimits): GroupageLoad {
  const b = branches(cargo, rule);
  if (b.kind === "one") return withinGroupage(b.road, limits) ? { kind: "fits", road: b.road } : { kind: "over_limits", road: b.road };
  const [st, ns] = [withinGroupage(b.stacked, limits), withinGroupage(b.not_stacked, limits)];
  if (!st && !ns) return { kind: "over_limits", road: b.stacked };
  if (st !== ns) return { kind: "ask_stackable", because: "limits", stacked: b.stacked, not_stacked: b.not_stacked };
  if (b.stacked.chargeable_kg.cmp(b.not_stacked.chargeable_kg) !== 0) {
    return { kind: "ask_stackable", because: "weight", stacked: b.stacked, not_stacked: b.not_stacked };
  }
  return { kind: "fits", road: b.not_stacked };
}

/** An FTL line's verdict: one truck takes the gross weight and (with pieces) the loading metres. */
export type TruckLoad =
  | { kind: "fits" }
  | { kind: "ask_stackable"; stacked_ldm: Dec; not_stacked_ldm: Dec }
  | { kind: "over_truck"; gross_kg: Dec; ldm: Dec | null };

export function truckLoad(cargo: NormalizedCargo, truck: TruckCapacity): TruckLoad {
  if (cargo.weight_kg_exact === null) throw new Error("an FTL capacity check needs a weight (gate first)");
  const gross_kg = cargo.weight_kg_exact.trimmed();
  const ldm = (unknownStacks: boolean) =>
    cargo.pieces.length > 0 ? ldmOf(floorM2(cargo.pieces, truck, unknownStacks), truck.ldm_width_m) : null;
  const [stacked, notStacked] = [ldm(true), ldm(false)];
  const fits = (l: Dec | null) => l === null || l.cmp(truck.max_ldm) <= 0;
  const overweight = gross_kg.cmp(truck.max_payload_kg) > 0;
  if (overweight || (!fits(stacked) && !fits(notStacked))) return { kind: "over_truck", gross_kg, ldm: stacked };
  if (fits(stacked) !== fits(notStacked)) return { kind: "ask_stackable", stacked_ldm: stacked!, not_stacked_ldm: notStacked! };
  return { kind: "fits" };
}

/** The first piece over the gauge, or null. A piece may be turned on the floor (its longer side along
 *  the trailer), never tipped. */
export function pieceOverGauge(cargo: NormalizedCargo, gauge: Gauge): NormalizedPiece | null {
  return cargo.pieces.find((p) => {
    const [long, short] = p.length_cm.cmp(p.width_cm) >= 0 ? [p.length_cm, p.width_cm] : [p.width_cm, p.length_cm];
    return long.cmp(gauge.max_piece_length_cm) > 0
      || short.cmp(gauge.max_piece_width_cm) > 0
      || p.height_cm.cmp(gauge.max_piece_height_cm) > 0;
  }) ?? null;
}
