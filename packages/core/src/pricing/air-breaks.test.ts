import { describe, it, expect } from "vitest";
import { Dec } from "../money/dec.js";
import { toMajorString } from "../money/money.js";
import { loadTariff, type WeightBreakWireSchema } from "../tariff/model.js";
import { upToHalfKg } from "../modes/air.js";
import { airFreight } from "./air-breaks.js";
import type { z } from "zod";

/**
 * Weight-break freight selection (research D5, R10, R11, R11b; docs/research/air-pricing-worked-examples.md).
 * W9 is SYD→HKG in AUD (historical TACT training figures). AUD is not a supported currency, so the
 * examples run in USD: both have 2 decimals, so every product rounds identically.
 */

type Break = z.infer<typeof WeightBreakWireSchema>;
function freight(rate: string, min: string | null, breaks: Break[], currency = "USD") {
  const r = loadTariff({
    id: "T", tenant_id: "t", version: "v", source: { kind: "test", ref: "air-breaks" }, valid_from: "2026-01-01", valid_to: "2026-12-31", port_groups: {},
    lines: [{
      id: "A1", offer_id: "O", mode: "AIR", carrier: "C", origin: { iata: "SYD" }, destination: { iata: "HKG" }, priority: 0, price_kind: "SELL", source_ref: "s",
      charges: [{ id: "AF", code: "AF", description: "Air freight", category: "FREIGHT", basis: "PER_KG_CHARGEABLE", rate, currency, ...(min ? { min } : {}), ...(breaks.length ? { breaks } : {}) }],
    }],
  });
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.tariff.lines[0]!.charges[0]!;
}

// W9: M 120.00 · N 6.70 · Q45 5.05 · Q100 3.35 · Q250 2.35 · Q500 2.10 · Q1000 1.85
const W9 = freight("6.70", "120.00", [
  { min_kg: "45", rate: "5.05" }, { min_kg: "100", rate: "3.35" }, { min_kg: "250", rate: "2.35" },
  { min_kg: "500", rate: "2.10" }, { min_kg: "1000", rate: "1.85" },
]);

/** amount · break minimum used (0 = N) · rated weight · whether M applied. */
const rate = (kg: string, higherBreakRule = true, ch = W9) => {
  const f = airFreight(ch, Dec.parse(kg), higherBreakRule);
  return [toMajorString(f.amount), f.choice.break_min_kg.toString(), f.choice.rated_kg.toFixedString(1), f.minimum_applied];
};

describe("W9 weight breaks (SYD→HKG, historical)", () => {
  it("a: 16.0 kg → 16 × 6.70 = 107.20 < M → 120.00", () => {
    expect(rate("16.0")).toEqual(["120.00", "0", "16.0", true]);
    expect(toMajorString(airFreight(W9, Dec.parse("16.0"), true).choice.amount)).toBe("107.20");
  });
  it("b: 12 kg → 80.40 < M → 120.00", () => {
    expect(rate("12")).toEqual(["120.00", "0", "12.0", true]);
  });
  it("c: 20.0 kg → N 134.00", () => {
    expect(rate("20.0")).toEqual(["134.00", "0", "20.0", false]);
  });
  it("d: 48 kg → Q45 48 × 5.05 = 242.40", () => {
    expect(rate("48")).toEqual(["242.40", "45", "48.0", false]);
  });
  it("e: 150.0 kg → Q100 150 × 3.35 = 502.50", () => {
    expect(rate("150.0")).toEqual(["502.50", "100", "150.0", false]);
  });
  it("f: 995 kg → Q500 2,089.50 vs Q1000 1,000 × 1.85 = 1,850.00 → 1,850.00, rated at 1,000 kg", () => {
    expect(rate("995")).toEqual(["1850.00", "1000", "1000.0", false]);
  });
});

describe("breakpoints: bp = higher minimum × higher rate ÷ lower rate (M ÷ N for the minimum), truncated to 3 dp, up to 0.5 kg (R11b)", () => {
  // [pair, bp numerator, lower rate, bp, just below bp, at bp]  — the first three from the source, three derived.
  type Rated = [string, string, string, boolean];
  const cases: [string, string, string, string, Rated, Rated][] = [
    ["M/N (source)", "120.00", "6.70", "18.0", ["120.00", "0", "17.5", true], ["120.60", "0", "18.0", false]],
    ["Q100/Q250 (source)", "587.50", "3.35", "175.5", ["586.25", "100", "175.0", false], ["587.50", "250", "250.0", false]],
    ["Q250/Q500 (source)", "1050.00", "2.35", "447.0", ["1049.28", "250", "446.5", false], ["1050.00", "500", "500.0", false]],
    ["N/Q45 (derived)", "227.25", "6.70", "34.0", ["224.45", "0", "33.5", false], ["227.25", "45", "45.0", false]],
    ["Q45/Q100 (derived)", "335.00", "5.05", "66.5", ["333.30", "45", "66.0", false], ["335.00", "100", "100.0", false]],
    ["Q500/Q1000 (derived)", "1850.00", "2.10", "881.0", ["1849.05", "500", "880.5", false], ["1850.00", "1000", "1000.0", false]],
  ];
  it.each(cases)("%s: breakpoint %s ÷ %s → %s kg; selection flips exactly there", (_pair, numerator, lower, bp, below, at) => {
    const point = upToHalfKg(Dec.divRound(Dec.parse(numerator), Dec.parse(lower), 3, "FLOOR"));
    expect(point.toFixedString(1)).toBe(bp);
    expect(rate(point.sub(Dec.parse("0.5")).toString())).toEqual(below);
    expect(rate(point.toString())).toEqual(at);
  });
});

describe("edge cases around the breakpoints (W9, derived)", () => {
  it("446.5 kg → Q250 1,049.275 → 1,049.28 (< 1,050.00): stays", () => {
    expect(rate("446.5")).toEqual(["1049.28", "250", "446.5", false]);
  });
  it("447.0 kg → Q250 would be 1,050.45 > 1,050.00 → Q500 rated at 500 kg", () => {
    expect(rate("447.0")).toEqual(["1050.00", "500", "500.0", false]);
  });
  it("880.5 kg → Q500 1,849.05 (< 1,850.00): stays", () => {
    expect(rate("880.5")).toEqual(["1849.05", "500", "880.5", false]);
  });
  it("881.0 kg → Q500 would be 1,850.10 > 1,850.00 → Q1000 rated at 1,000 kg", () => {
    expect(rate("881.0")).toEqual(["1850.00", "1000", "1000.0", false]);
  });
});

describe("break rules", () => {
  it("O11: break minimums are inclusive — 45.0 kg is Q45 (227.25), not N (301.50); 44.5 kg is bumped to Q45", () => {
    expect(rate("45.0")).toEqual(["227.25", "45", "45.0", false]);
    expect(rate("44.5")).toEqual(["227.25", "45", "45.0", false]); // N would be 298.15
  });
  it("a tie keeps the actual-weight break (switch only when strictly lower)", () => {
    const tie = freight("2.00", null, [{ min_kg: "100", rate: "1.00" }]);
    expect(rate("50", true, tie)).toEqual(["100.00", "0", "50.0", false]); // Q100 at 100 kg is also 100.00
    expect(rate("50.5", true, tie)).toEqual(["100.00", "100", "100.0", false]); // N 101.00 > 100.00
  });
  it("with the higher-break rule off there is no bump", () => {
    expect(rate("995", false)).toEqual(["2089.50", "500", "995.0", false]);
    expect(rate("44.5", false)).toEqual(["298.15", "0", "44.5", false]);
    expect(rate("447.0", false)).toEqual(["1050.45", "250", "447.0", false]);
  });
  it("the minimum applies only when the chosen break's amount is strictly lower than M", () => {
    const equal = freight("2.00", "100.00", []);
    expect(rate("50", true, equal)).toEqual(["100.00", "0", "50.0", false]); // 50 × 2.00 = 100.00 = M
    expect(rate("49.5", true, equal)).toEqual(["100.00", "0", "49.5", true]); // 99.00 < M
    expect(rate("1", true, freight("6.70", null, []))).toEqual(["6.70", "0", "1.0", false]); // no M, no breaks: N alone
  });
});

describe("review A — only breaks that can win are priced", () => {
  it("a lower break is never priced (rates are non-increasing at load), so an extreme N cannot overflow a quote it cannot win", () => {
    const steep = freight("999999999999", null, [{ min_kg: "1000", rate: "0.01" }]);
    expect(rate("20000", true, steep)).toEqual(["200.00", "1000", "20000.0", false]);
  });
});

