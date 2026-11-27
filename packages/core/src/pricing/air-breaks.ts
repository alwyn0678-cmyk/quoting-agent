import { Dec } from "../money/dec.js";
import { chargeAmount, type Money } from "../money/money.js";
import type { ChargeDef } from "../tariff/model.js";

/**
 * Weight-break air freight (research D5, R10, R11; ASSUMPTIONS.md K7–K9). A weight-break charge holds N
 * as its own rate from 0 kg, Q-breaks in `breaks` (inclusive minimums, non-increasing rates — enforced
 * at load) and M as its `min`:
 *   freight = max(M, min over eligible breaks b of round(max(CW, min_b) × rate_b))
 * The actual-weight break (the highest minimum CW reaches) is the default. With the higher-break rule
 * on, a higher break rated at its own minimum replaces the choice only when its amount is STRICTLY
 * lower, so a tie keeps the actual-weight break. A lower break is eligible too, but is never priced:
 * rates are non-increasing (enforced at load), so at the same weight it can only cost as much or more
 * (review A: an extreme N can then not overflow a quote it could not win). Each product is rounded
 * once to the currency's minor unit with the engine's rule (half away from zero).
 */

export interface FreightChoice {
  /** The break used: its minimum (0 = N, the charge's own rate) and its rate. */
  break_min_kg: Dec;
  rate: Dec;
  /** The weight the rate applies to: CW, or a higher break's minimum when the rule bumps it. */
  rated_kg: Dec;
  /** round(rated_kg × rate), before the minimum. */
  amount: Money;
}

export interface AirFreight {
  choice: FreightChoice;
  /** The freight charged: the choice's amount, or M when that is lower. */
  amount: Money;
  minimum_applied: boolean;
}

export function airFreight(ch: ChargeDef, chargeableKg: Dec, higherBreakRule: boolean): AirFreight {
  const bands = [{ min_kg: Dec.ZERO, rate: ch.rate }, ...ch.breaks];
  const at = (b: (typeof bands)[number], rated: Dec): FreightChoice => ({ break_min_kg: b.min_kg, rate: b.rate, rated_kg: rated, amount: chargeAmount(b.rate, rated, ch.currency) });
  let actual = 0;
  for (const [i, b] of bands.entries()) if (chargeableKg.cmp(b.min_kg) >= 0) actual = i;
  let choice = at(bands[actual]!, chargeableKg);
  if (higherBreakRule) {
    for (const b of bands.slice(actual + 1)) {
      const candidate = at(b, b.min_kg);
      if (candidate.amount.minor < choice.amount.minor) choice = candidate;
    }
  }
  if (ch.min && choice.amount.minor < ch.min.minor) return { choice, amount: ch.min, minimum_applied: true };
  return { choice, amount: choice.amount, minimum_applied: false };
}
