import { Dec } from "../money/dec.js";
import type { NormalizedCargo, NormalizedPiece } from "../request/normalize.js";
import type { RequestField } from "../request/schema.js";
import { DEFAULT_VOLUME_DIVISOR } from "../tariff/model.js";
import type { AirQuantities, ModeModule } from "./modes.js";

/**
 * Air general cargo quantities (P1b; research docs/research/air-pricing-worked-examples.md, ASSUMPTIONS.md
 * K11–K16). Pure and exact; the only roundings are the research's own:
 *   volume weight — each dimension half up to a whole unit IN THE UNIT IT WAS GIVEN (R4, D2: mm/m are
 *     converted exactly to cm, inches and feet stay inches) → piece volume × qty → Σ over the shipment
 *     (R7, D4) → ÷ divisor → truncate to 3 dp (R5c) → up to the next 0.5 kg (R5, D3);
 *   gross — Σ actual weight, exact kg (lb converted exactly) → up to the next 0.5 kg;
 *   chargeable — max(gross, volume), sum against sum (R1, R7).
 * The divisor is the rate line's (cm³/kg, default 6000). IATA pairs 6000 cm³/kg with 366 in³/kg (R3);
 * no other divisor has a published inch value, so inches are then converted exactly to cm — as they are
 * when one shipment mixes inch and metric pieces.
 */

const TWO = Dec.fromInt(2);
const CM3_PER_M3 = Dec.parse("1000000");
const IN3_PER_FT3 = Dec.fromInt(1728);
/** Exact: (0.3048 m)³. */
const M3_PER_FT3 = Dec.parse("0.028316846592");
const IATA_CM3_PER_KG = Dec.parse("6000");
const IATA_IN3_PER_KG = Dec.fromInt(366);

/** R4: half or more rounds up, less rounds down (dimensions are positive). */
const whole = (d: Dec): Dec => d.round(0, "HALF_AWAY_FROM_ZERO");

/** R5: a fraction of a kilogram is charged as the next higher half kilogram (exact). */
export function upToHalfKg(kg: Dec): Dec {
  return Dec.divRound(kg.mul(TWO).round(0, "CEILING"), TWO, 1, "FLOOR");
}

/** D3: volume ÷ divisor, truncated to 3 dp, then up to the next half kilogram. */
const volumeWeight = (volume: Dec, divisor: Dec): Dec => upToHalfKg(Dec.divRound(volume, divisor, 3, "FLOOR"));

const sum = (ds: Dec[]): Dec => ds.reduce((acc, d) => acc.add(d), Dec.ZERO);
const cm3 = (p: NormalizedPiece): Dec => whole(p.length_cm).mul(whole(p.width_cm)).mul(whole(p.height_cm)).mul(Dec.fromInt(p.qty));
const in3 = (p: NormalizedPiece): Dec => {
  const i = p.inches!;
  return whole(i.length).mul(whole(i.width)).mul(whole(i.height)).mul(Dec.fromInt(p.qty));
};

function volumeOf(cargo: NormalizedCargo, cm3PerKg: Dec): { volume: Dec; divisor: Dec; divisor_unit: AirQuantities["divisor_unit"] } {
  const inchDivisor = cm3PerKg.cmp(IATA_CM3_PER_KG) === 0 ? IATA_IN3_PER_KG : null;
  if (cargo.pieces.length > 0) {
    if (inchDivisor && cargo.pieces.every((p) => p.inches !== null)) return { volume: sum(cargo.pieces.map(in3)), divisor: inchDivisor, divisor_unit: "in3/kg" };
    return { volume: sum(cargo.pieces.map(cm3)), divisor: cm3PerKg, divisor_unit: "cm3/kg" };
  }
  // No pieces: the effective volume is the stated one (normalize.ts).
  const stated = cargo.stated_volume;
  if (!stated) throw new Error("AIR quantities need weight and volume (gate first)");
  if (stated.unit === "cft" && inchDivisor) return { volume: stated.value.mul(IN3_PER_FT3), divisor: inchDivisor, divisor_unit: "in3/kg" };
  const m3 = stated.unit === "cft" ? stated.value.mul(M3_PER_FT3) : stated.value;
  return { volume: m3.mul(CM3_PER_M3), divisor: cm3PerKg, divisor_unit: "cm3/kg" };
}

/** Plausibility ceilings for one air shipment, just above a large freighter's payload (ASSUMPTIONS.md
 *  K23): beyond them the gate answers request_too_large instead of quoting. */
export const AIR_MAX_WEIGHT_KG = Dec.parse("150000");
export const AIR_MAX_VOLUME_CBM = Dec.parse("900");

/** The effective totals beyond the air ceilings. */
export function airOversize(cargo: NormalizedCargo): ("weight" | "volume")[] {
  const out: ("weight" | "volume")[] = [];
  if (cargo.weight_kg && cargo.weight_kg.cmp(AIR_MAX_WEIGHT_KG) > 0) out.push("weight");
  if (cargo.volume_cbm && cargo.volume_cbm.cmp(AIR_MAX_VOLUME_CBM) > 0) out.push("volume");
  return out;
}

export const AIR: ModeModule = {
  mode: "AIR",
  missingFields(cargo) {
    const missing: RequestField[] = [];
    if (cargo.weight_kg === null) missing.push("weight");
    if (cargo.volume_cbm === null) missing.push("volume");
    return missing;
  },
  quantities(cargo, opts) {
    if (cargo.weight_kg_exact === null || cargo.volume_cbm === null) throw new Error("AIR quantities need weight and volume (gate first)");
    const { volume, divisor, divisor_unit } = volumeOf(cargo, opts?.volume_divisor ?? Dec.parse(DEFAULT_VOLUME_DIVISOR));
    const gross_kg = upToHalfKg(cargo.weight_kg_exact);
    const volume_kg = volumeWeight(volume, divisor);
    return {
      containers: {},
      teu: Dec.ZERO,
      weight_tonnes: null,
      volume_cbm: null,
      revenue_tons: null,
      air: { gross_kg, volume_kg, chargeable_kg: gross_kg.max(volume_kg), divisor, divisor_unit },
    };
  },
};
