import { Dec } from "../money/dec.js";
import { normalizeEquipment, type IsoType } from "../places/equipment.js";
import type { Cargo } from "./schema.js";

/**
 * Cargo normalisation: every unit conversion and every total happens here, in exact decimals, with
 * exact definitional constants (1 lb = 0.45359237 kg; 1 in = 2.54 cm; 1 ft = 30.48 cm). Totals are
 * DERIVED from pieces; a stated total that disagrees beyond CONFLICT_TOLERANCE is reported as a
 * conflict for the gate to escalate — the engine never silently picks one of two contradicting facts.
 * Air (P1b) rounds in the units the customer used, so the as-stated inch dimensions, the exact gross
 * and the stated volume's unit are kept alongside the canonical totals.
 */

/** Canonical scales for normalised totals (spec §1): weight kg 3 dp, volume m³ 6 dp. */
export const WEIGHT_SCALE = 3;
export const VOLUME_SCALE = 6;
const canon = (d: Dec | null, scale: number): Dec | null => (d === null ? null : d.round(scale, "HALF_AWAY_FROM_ZERO").trimmed());

/** Physical plausibility bounds on effective totals (1,000,000 t; 10,000,000 m³): beyond them the
 *  request is rejected as request_too_large before any pricing arithmetic. */
export const MAX_TOTAL_WEIGHT_KG = Dec.parse("1000000000");
export const MAX_TOTAL_VOLUME_CBM = Dec.parse("10000000");

/** Relative difference above which stated and derived totals conflict (ASSUMPTIONS.md H3). */
export const CONFLICT_TOLERANCE = Dec.parse("0.02");

const KG_PER: Record<"kg" | "lb" | "t", Dec> = { kg: Dec.ONE, lb: Dec.parse("0.45359237"), t: Dec.parse("1000") };
const CM_PER: Record<"mm" | "cm" | "m" | "in" | "ft", Dec> = {
  mm: Dec.parse("0.1"), cm: Dec.ONE, m: Dec.parse("100"), in: Dec.parse("2.54"), ft: Dec.parse("30.48"),
};
const CBM_PER: Record<"cbm" | "cft", Dec> = { cbm: Dec.ONE, cft: Dec.parse("0.028316846592") };
const CM3_PER_CBM = Dec.parse("1000000");

const toKg = (w: { value: string; unit: keyof typeof KG_PER }) => Dec.parse(w.value).mul(KG_PER[w.unit]);
const toCm = (l: { value: string; unit: keyof typeof CM_PER }) => Dec.parse(l.value).mul(CM_PER[l.unit]);
const toCbm = (v: { value: string; unit: keyof typeof CBM_PER }) => Dec.parse(v.value).mul(CBM_PER[v.unit]);
const INCHES_PER_FOOT = Dec.parse("12");
type Length = { value: string; unit: keyof typeof CM_PER };
const imperial = (l: Length) => l.unit === "in" || l.unit === "ft";
const toIn = (l: Length) => Dec.parse(l.value).mul(l.unit === "ft" ? INCHES_PER_FOOT : Dec.ONE);

export interface NormalizedPiece {
  qty: number;
  length_cm: Dec;
  width_cm: Dec;
  height_cm: Dec;
  weight_kg_each: Dec | null;
  stackable: boolean | null;
  /** Exact inches when all three dimensions were given in inches or feet; null otherwise (air D2). */
  inches: { length: Dec; width: Dec; height: Dec } | null;
}

export interface NormalizedCargo {
  containers: { raw: string; iso: IsoType | null; qty: number }[];
  pieces: NormalizedPiece[];
  /** Effective totals: derived from pieces when available, else stated; null when unknown or 0. */
  weight_kg: Dec | null;
  volume_cbm: Dec | null;
  /** `weight_kg` before the canonical 3-dp rounding (exact kg; null exactly when `weight_kg` is). */
  weight_kg_exact: Dec | null;
  /** The stated total volume as written (exact, in its own unit); null when none was stated. */
  stated_volume: { value: Dec; unit: keyof typeof CBM_PER } | null;
  conflicts: ("weight" | "volume")[];
  /** Effective totals beyond the plausibility bounds (gate: request_too_large). */
  oversize: ("weight" | "volume")[];
}

function differsBeyondTolerance(derived: Dec, stated: Dec): boolean {
  const diff = derived.sub(stated);
  const absDiff = diff.isNegative() ? diff.neg() : diff;
  // |derived − stated| > tolerance × stated  (stated > 0 by schema; 0 only after canonical rounding,
  // where any non-zero derived total then conflicts)
  return absDiff.cmp(CONFLICT_TOLERANCE.mul(stated)) > 0;
}

export function normalizeCargo(cargo: Cargo): NormalizedCargo {
  const pieces: NormalizedPiece[] = cargo.pieces.map((p) => ({
    qty: p.qty,
    length_cm: toCm(p.length),
    width_cm: toCm(p.width),
    height_cm: toCm(p.height),
    weight_kg_each: p.weight_each ? toKg(p.weight_each) : null,
    stackable: p.stackable,
    inches: [p.length, p.width, p.height].every(imperial) ? { length: toIn(p.length), width: toIn(p.width), height: toIn(p.height) } : null,
  }));

  let derivedWeight: Dec | null = null;
  let derivedVolume: Dec | null = null;
  /** Some pieces weighed, some not: their sum is a LOWER BOUND on the total (close-out A1). */
  let weighedLowerBound: Dec | null = null;
  if (pieces.length > 0) {
    derivedVolume = pieces.reduce(
      (acc, p) => acc.add(p.length_cm.mul(p.width_cm).mul(p.height_cm).mul(Dec.fromInt(p.qty))),
      Dec.ZERO,
    );
    derivedVolume = Dec.divRound(derivedVolume, CM3_PER_CBM, derivedVolume.scale + 6, "HALF_AWAY_FROM_ZERO");
    derivedVolume = derivedVolume.trimmed(); // canonical (exact: division by 10^6)
    const weighed = pieces.filter((p) => p.weight_kg_each !== null);
    const weighedSum = weighed.reduce((acc, p) => acc.add(p.weight_kg_each!.mul(Dec.fromInt(p.qty))), Dec.ZERO);
    if (weighed.length === pieces.length) derivedWeight = weighedSum;
    else if (weighed.length > 0) weighedLowerBound = weighedSum;
  }
  // Pieces always carry dimensions (schema), so derived volume is never partial: no volume lower bound.

  // Aggregate exactly, then round once to the canonical scales.
  const exactDerivedWeight = derivedWeight;
  const exactStatedWeight = cargo.stated_total_weight ? toKg(cargo.stated_total_weight) : null;
  derivedWeight = canon(derivedWeight, WEIGHT_SCALE);
  derivedVolume = canon(derivedVolume, VOLUME_SCALE);
  weighedLowerBound = canon(weighedLowerBound, WEIGHT_SCALE);
  const statedWeight = canon(exactStatedWeight, WEIGHT_SCALE);
  const statedVolume = canon(cargo.stated_total_volume ? toCbm(cargo.stated_total_volume) : null, VOLUME_SCALE);

  const conflicts: ("weight" | "volume")[] = [];
  const belowLowerBound =
    weighedLowerBound !== null && statedWeight !== null && statedWeight.cmp(weighedLowerBound) < 0 && differsBeyondTolerance(weighedLowerBound, statedWeight);
  if ((derivedWeight && statedWeight && differsBeyondTolerance(derivedWeight, statedWeight)) || belowLowerBound) conflicts.push("weight");
  if (derivedVolume && statedVolume && differsBeyondTolerance(derivedVolume, statedVolume)) conflicts.push("volume");

  // A total that is 0 at the canonical scale is not a usable fact: treated as not stated, so the gate
  // asks for it (missing_required_field) instead of quoting a zero (close-out A2).
  const nonZero = (d: Dec | null): Dec | null => (d === null || d.isZero() ? null : d);
  // A derived total of 0 (sub-rounding pieces) never hides a stated one: the stated total stays the
  // effective value and the disagreement is a conflict above (review R1).
  const weight = nonZero(derivedWeight) ?? nonZero(statedWeight);
  const weightExact = nonZero(derivedWeight) ? exactDerivedWeight : nonZero(statedWeight) ? exactStatedWeight : null;
  const volume = nonZero(derivedVolume) ?? nonZero(statedVolume);
  const oversize: ("weight" | "volume")[] = [];
  if ([derivedWeight, statedWeight].some((w) => w && w.cmp(MAX_TOTAL_WEIGHT_KG) > 0)) oversize.push("weight");
  if ([derivedVolume, statedVolume].some((v) => v && v.cmp(MAX_TOTAL_VOLUME_CBM) > 0)) oversize.push("volume");

  return {
    containers: cargo.containers.map((c) => ({ raw: c.type_raw, iso: normalizeEquipment(c.type_raw), qty: c.qty })),
    pieces,
    weight_kg: weight,
    volume_cbm: volume,
    weight_kg_exact: weightExact,
    stated_volume: cargo.stated_total_volume ? { value: Dec.parse(cargo.stated_total_volume.value), unit: cargo.stated_total_volume.unit } : null,
    conflicts,
    oversize,
  };
}
