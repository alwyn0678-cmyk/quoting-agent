import { Dec } from "../money/dec.js";
import { chargeAmount, money, type Money } from "../money/money.js";
import type { ChargeDef, WeightBand } from "../tariff/model.js";

/**
 * Banded groupage freight (P1b road, design §4; research R11–R13, D5, D6, W6; ASSUMPTIONS.md L20–L22).
 * The chargeable weight (whole kg) falls in exactly one band [from, below) — the bands are contiguous
 * from 0 kg (enforced at load). The band's amount is its rate × CW ÷ 100 (PER_100KG) or its rate
 * (PER_SHIPMENT, a job rate), rounded once half away from zero. Under CARRIER_FLOOR (R12: "the
 * maximum charge for one band ... will apply as the minimum charge for the next band"), chained so a
 * charge never falls as the weight rises (review A L2):
 *   floor₀ = 0;  floorₙ = max(floorₙ₋₁, band n−1's amount at its top weight)
 *   freight = max(minimum, band amount, floorₙ)
 * — the opposite direction of the air higher-break rule. A tie keeps the band's own amount.
 */

const HUNDRED_KG = 2; // the decimal shift of kg → units of 100 kg

export interface BandFreight {
  band: WeightBand;
  /** The quantity the band's rate applies to: CW in units of 100 kg, or 1 for a job rate. */
  qty: Dec;
  /** round(rate × qty), before the floor and the minimum. */
  band_amount: Money;
  /** The freight charged. */
  amount: Money;
  floor_applied: boolean;
  minimum_applied: boolean;
}

/** The quantity a band's rate applies to at `kg` (exact: kg ÷ 100 is a decimal shift). */
export const bandQty = (band: WeightBand, kg: Dec): Dec =>
  band.basis === "PER_100KG" ? Dec.of(kg.coef, kg.scale + HUNDRED_KG).trimmed() : Dec.ONE;

const bandAmount = (ch: ChargeDef, band: WeightBand, kg: Dec): Money => chargeAmount(band.rate, bandQty(band, kg), ch.currency);

export function bandFreight(ch: ChargeDef, cwKg: Dec): BandFreight {
  const i = ch.bands.findIndex((b) => cwKg.cmp(b.from_kg) >= 0 && (b.below_kg === null || cwKg.cmp(b.below_kg) < 0));
  if (i < 0) throw new Error(`no weight band of charge '${ch.id}' holds ${cwKg} kg`);
  const band = ch.bands[i]!;
  const band_amount = bandAmount(ch, band, cwKg);
  let floor = 0n;
  if (ch.band_policy === "CARRIER_FLOOR") {
    for (const below of ch.bands.slice(0, i)) {
      const top = bandAmount(ch, below, below.to_kg!).minor; // every band below the last has a top
      if (top > floor) floor = top;
    }
  }
  const minimum = ch.min?.minor ?? 0n;
  const minor = [band_amount.minor, floor, minimum].reduce((a, b) => (b > a ? b : a));
  const floor_applied = minor > band_amount.minor && minor === floor;
  return {
    band,
    qty: bandQty(band, cwKg),
    band_amount,
    amount: money(minor, ch.currency),
    floor_applied,
    minimum_applied: minor > band_amount.minor && !floor_applied,
  };
}
