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
 * Stackability is never guessed (D2): when a piece's is unknown and the line has a loading-metre term,
 * CW is computed both ways; equal → that CW (recorded as unknown), different → the caller must ask.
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
}

export const DEFAULT_LDM_WIDTH_M = "2.4";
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

/** Floor places a piece line takes: two-high when stackable. */
const places = (p: NormalizedPiece, stackable: boolean): Dec => Dec.fromInt(stackable ? Math.ceil(p.qty / 2) : p.qty);

function floorM2(pieces: readonly NormalizedPiece[], unknownStacks: boolean): Dec {
  const m2 = sum(pieces.map((p) => p.length_cm.mul(p.width_cm).mul(places(p, p.stackable ?? unknownStacks))));
  return shift(m2, 4); // cm² → m²
}

function weigh(cargo: NormalizedCargo, rule: RoadCwRule, unknownStacks: boolean): Omit<RoadQuantities, "stackability"> {
  if (cargo.weight_kg_exact === null) throw new Error("road chargeable weight needs a weight (gate first)");
  const actual_kg = cargo.weight_kg_exact.trimmed();
  const volume_m3 = volumeM3(cargo);
  const volume_kg = "kg_per_m3" in rule.volume
    ? volume_m3.mul(rule.volume.kg_per_m3).trimmed()
    : Dec.divRound(volume_m3.mul(DM3_PER_M3), rule.volume.dm3_per_kg, SCALE, "CEILING").trimmed();
  const floor_m2 = cargo.pieces.length > 0 ? floorM2(cargo.pieces, unknownStacks) : null;
  const ldm = floor_m2 === null ? null : Dec.divRound(floor_m2, rule.ldm_width_m, SCALE, "CEILING").trimmed();
  const ldm_kg = floor_m2 === null || rule.kg_per_ldm === null ? null : Dec.divRound(floor_m2.mul(rule.kg_per_ldm), rule.ldm_width_m, SCALE, "CEILING").trimmed();
  const heaviest = [volume_kg, ...(ldm_kg ? [ldm_kg] : [])].reduce((a, b) => a.max(b), actual_kg);
  return { actual_kg, volume_m3, volume_kg, floor_m2, ldm, ldm_kg, chargeable_kg: roundWeight(heaviest, rule.rounding) };
}

export function roadChargeableWeight(cargo: NormalizedCargo, rule: RoadCwRule): RoadCw {
  const usesFloor = rule.kg_per_ldm !== null && cargo.pieces.length > 0;
  if (!usesFloor) return { kind: "cw", road: { ...weigh(cargo, rule, false), stackability: "NOT_USED" } };
  if (cargo.pieces.every((p) => p.stackable !== null)) return { kind: "cw", road: { ...weigh(cargo, rule, false), stackability: "STATED" } };
  const stacked = weigh(cargo, rule, true);
  const notStacked = weigh(cargo, rule, false);
  if (stacked.chargeable_kg.cmp(notStacked.chargeable_kg) !== 0) {
    return { kind: "stackability_decisive", if_stackable_kg: stacked.chargeable_kg, if_not_stackable_kg: notStacked.chargeable_kg };
  }
  return { kind: "cw", road: { ...notStacked, stackability: "UNKNOWN_SAME_BOTH_WAYS" } };
}
