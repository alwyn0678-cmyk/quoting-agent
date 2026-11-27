import { describe, it, expect } from "vitest";
import { Dec } from "../money/dec.js";
import { toMajorString, type Currency } from "../money/money.js";
import { loadTariff, type ChargeWire, type RateLineWire, type TariffWire } from "../tariff/model.js";
import { normalizeCargo } from "../request/normalize.js";
import type { Cargo, Piece } from "../request/schema.js";
import { checkInvariants, guardPricing } from "../guard/guard.js";
import type { MarginRule } from "../margin/margin.js";
import { price, type PriceInput, type PricingContext } from "./engine.js";
import type { ChargeLine, PricingResult, RouteOption } from "./types.js";

/**
 * Air pricing end to end (P1b air T4): quantities per rate line → weight-break freight → per-kg
 * surcharges → receipts → guard. Numbers are the research's worked examples W10–W13
 * (docs/research/air-pricing-worked-examples.md); W12's rates are INVENTED there.
 */

const ch = (over: Partial<ChargeWire> & Pick<ChargeWire, "id" | "rate">): ChargeWire => ({
  code: over.id, description: over.id, category: "SURCHARGE", basis: "PER_KG_CHARGEABLE", currency: "EUR", ...over,
});
const W12_FREIGHT = ch({
  id: "AF", category: "FREIGHT", rate: "4.80", min: "75.00",
  breaks: [{ min_kg: "45", rate: "3.90" }, { min_kg: "100", rate: "3.20" }, { min_kg: "300", rate: "2.95" }, { min_kg: "500", rate: "2.70" }, { min_kg: "1000", rate: "2.50" }],
});
const W12_CHARGES: ChargeWire[] = [
  W12_FREIGHT,
  ch({ id: "MYC", description: "Fuel surcharge", rate: "1.10" }),
  ch({ id: "SCC", description: "Security surcharge", rate: "0.15" }),
  ch({ id: "SCR", description: "Screening", category: "LOCAL", basis: "PER_KG_GROSS", rate: "0.06", min: "25.00" }),
  ch({ id: "THC", description: "Origin terminal handling", category: "LOCAL", rate: "0.12", min: "30.00" }),
  ch({ id: "AWC", description: "AWB fee", category: "DOCUMENT", basis: "PER_SHIPMENT", rate: "35.00" }),
];
const airLine = (over: Partial<RateLineWire> = {}): RateLineWire => ({
  id: "W12", offer_id: "AO1", mode: "AIR", carrier: "Linkair", origin: { iata: "AMS" }, destination: { iata: "JFK" },
  priority: 0, price_kind: "SELL", transit_days: 2, source_ref: "linkair.xlsx!W12", charges: W12_CHARGES, ...over,
});
const tariff = (lines: RateLineWire[]): TariffWire => ({
  id: "TA", tenant_id: "linkport", version: "2026-11-v1", source: { kind: "test", ref: "air" }, valid_from: "2026-10-01", valid_to: "2026-12-31", port_groups: {}, lines,
});
const load = (w: TariffWire) => {
  const r = loadTariff(w);
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.tariff;
};
const ctx = (quote: Currency = "EUR", rules: MarginRule[] = []): PricingContext => ({
  as_of: "2026-10-21", quote_currency: quote, max_options: 3, quote_validity_days: 14, fx: null, margin_rules: rules, port_groups: {},
});
const piece = (qty: number, l: string, w: string, h: string, kg?: string): Piece => ({
  qty, length: { value: l, unit: "cm" }, width: { value: w, unit: "cm" }, height: { value: h, unit: "cm" }, weight_each: kg ? { value: kg, unit: "kg" } : null, stackable: null,
});
const cargo = (pieces: Piece[], over: Partial<Cargo> = {}): Cargo => ({
  containers: [], pieces, stated_total_weight: null, stated_total_volume: null, commodity: null, dangerous_goods: null, temperature_controlled: null, ...over,
});
const airInput = (cg: Cargo, origin = "AMS", destination = "JFK"): PriceInput => ({ mode: "AIR", origin, destination, cargo: normalizeCargo(cg), ready_date: null });
// W12: 2 pallets 120 × 80 × 85.3 cm at 118.3 kg; 1 carton 60.4 × 40.6 × 50.5 cm at 22.4 kg → gross 259.0, volume 293.0.
const W12_CARGO = cargo([piece(2, "120", "80", "85.3", "118.3"), piece(1, "60.4", "40.6", "50.5", "22.4")]);

function priced(r: PricingResult): RouteOption {
  if (r.kind !== "priced") throw new Error(`expected priced, got ${r.reason}: ${r.detail}`);
  return r.candidates[0]!;
}
const lineOf = (o: RouteOption, id: string): ChargeLine => o.legs[0]!.lines.find((l) => l.receipt.charge_id === id)!;
const amounts = (o: RouteOption) => Object.fromEntries(o.legs[0]!.lines.map((l) => [l.receipt.charge_id, toMajorString(l.sell)]));
const view = (l: ChargeLine) => [l.qty.toString(), l.rate.toString(), toMajorString(l.sell), l.clamped];

describe("W12 end to end (INVENTED rates): CW 293.0 → freight rated at 300.0 kg, total 1,346.41", () => {
  const input = airInput(W12_CARGO);
  const tariffs = [load(tariff([airLine()]))];
  const r = price(input, tariffs, ctx());
  const o = priced(r);

  it("freight: Q100 293.0 × 3.20 = 937.60 vs Q300 300 × 2.95 = 885.00 → 885.00 rated at 300.0 kg", () => {
    expect(view(lineOf(o, "AF"))).toEqual(["300", "2.95", "885.00", null]);
  });
  it("surcharges on the physical CW 293.0 (fuel 322.30, security 43.95, THC 35.16), screening on gross 259.0 (15.54 → min 25.00), AWB 35.00", () => {
    expect(view(lineOf(o, "MYC"))).toEqual(["293", "1.1", "322.30", null]);
    expect(view(lineOf(o, "SCC"))).toEqual(["293", "0.15", "43.95", null]);
    expect(view(lineOf(o, "SCR"))).toEqual(["259", "0.06", "25.00", "min"]);
    expect(view(lineOf(o, "THC"))).toEqual(["293", "0.12", "35.16", null]);
    expect(view(lineOf(o, "AWC"))).toEqual(["1", "35", "35.00", null]);
    expect(toMajorString(o.totals.quote)).toBe("1346.41");
  });
  it("receipts record the break used, the rated weight, the physical CW, gross, volume, divisor and whether M applied", () => {
    const air = lineOf(o, "AF").receipt.air!;
    expect([air.chargeable_kg, air.gross_kg, air.volume_kg, air.divisor].map(String)).toEqual(["293", "259", "293", "6000"]);
    expect(air.divisor_unit).toBe("cm3/kg");
    expect(air.weight_break && [String(air.weight_break.break_min_kg), String(air.weight_break.rated_kg), air.weight_break.minimum_applied]).toEqual(["300", "300", false]);
    expect(lineOf(o, "MYC").receipt.air).toMatchObject({ weight_break: null });
    expect(String(lineOf(o, "MYC").receipt.air!.chargeable_kg)).toBe("293");
    expect(o.legs[0]!.quantities.air?.chargeable_kg.toString()).toBe("293");
  });
  it("the guard recomputes it clean", () => {
    expect(guardPricing(input, tariffs, ctx(), r)).toEqual([]);
  });
  it("with the higher-break rule off: Q100 293.0 × 3.20 = 937.60, total 1,399.01", () => {
    const off = [load(tariff([airLine({ higher_break_rule: false })]))];
    const r2 = price(input, off, ctx());
    const o2 = priced(r2);
    expect(view(lineOf(o2, "AF"))).toEqual(["293", "3.2", "937.60", null]);
    expect(lineOf(o2, "AF").receipt.air!.weight_break).toMatchObject({ minimum_applied: false });
    expect(String(lineOf(o2, "AF").receipt.air!.weight_break!.break_min_kg)).toBe("100");
    expect(toMajorString(o2.totals.quote)).toBe("1399.01");
    expect(guardPricing(input, off, ctx(), r2)).toEqual([]);
  });
});

describe("W10, W11, W13", () => {
  it("W10: 2 pcs 40 × 50 × 50 cm, 25.0 kg → CW 33.5 × N 3.15 = 105.525 → 105.53", () => {
    const t = [load(tariff([airLine({ charges: [ch({ id: "AF", category: "FREIGHT", rate: "3.15" })] })]))];
    const input = airInput(cargo([piece(2, "40", "50", "50")], { stated_total_weight: { value: "25.0", unit: "kg" } }));
    const r = price(input, t, ctx());
    expect(view(lineOf(priced(r), "AF"))).toEqual(["33.5", "3.15", "105.53", null]);
    expect(guardPricing(input, t, ctx(), r)).toEqual([]);
  });
  it("W11 (HKD, historical): 10 boxes 30 × 50 × 40 cm, 200.0 kg → VW 100.0 → CW 200.0 × Q100 68.01 = 13,602.00", () => {
    // Only the Q100 rate is in the source; N is INVENTED above it (any N ≥ 68.01 gives the same result).
    const af = ch({ id: "AF", category: "FREIGHT", currency: "HKD", rate: "80.00", breaks: [{ min_kg: "100", rate: "68.01" }] });
    const t = [load(tariff([airLine({ origin: { iata: "HKG" }, destination: { iata: "AMS" }, charges: [af] })]))];
    const input = airInput(cargo([piece(10, "30", "50", "40")], { stated_total_weight: { value: "200.0", unit: "kg" } }), "HKG", "AMS");
    const r = price(input, t, ctx("HKD"));
    const o = priced(r);
    expect(String(o.legs[0]!.quantities.air!.volume_kg)).toBe("100");
    expect(view(lineOf(o, "AF"))).toEqual(["200", "68.01", "13602.00", null]);
    expect(guardPricing(input, t, ctx("HKD"), r)).toEqual([]);
  });
  it("W13: W9 at 16.0 kg → freight M 120.00 and fuel 16.0 × 1.10 = 17.60 still applies (INVENTED rule, O4)", () => {
    // W9 is AUD in the source; USD has the same 2 decimals.
    const usd = (c: ChargeWire): ChargeWire => ({ ...c, currency: "USD" });
    const af = usd(ch({ id: "AF", category: "FREIGHT", rate: "6.70", min: "120.00", breaks: [{ min_kg: "45", rate: "5.05" }, { min_kg: "100", rate: "3.35" }, { min_kg: "250", rate: "2.35" }, { min_kg: "500", rate: "2.10" }, { min_kg: "1000", rate: "1.85" }] }));
    const t = [load(tariff([airLine({ charges: [af, usd(ch({ id: "MYC", rate: "1.10" }))] })]))];
    const input = airInput(cargo([piece(1, "30", "30", "30")], { stated_total_weight: { value: "16.0", unit: "kg" } }));
    const r = price(input, t, ctx("USD"));
    const o = priced(r);
    expect(amounts(o)).toEqual({ AF: "120.00", MYC: "17.60" });
    expect(lineOf(o, "AF").clamped).toBe("min");
    expect(lineOf(o, "AF").receipt.air!.weight_break).toMatchObject({ minimum_applied: true });
    expect(String(lineOf(o, "AF").receipt.air!.weight_break!.rated_kg)).toBe("16");
    expect(guardPricing(input, t, ctx("USD"), r)).toEqual([]);
  });
});

describe("air lines in the engine: per-line divisor, margin, lane", () => {
  it("each rate line's quantities use its own volume divisor (W12 cargo on a 5000 line: 1,757,460 ÷ 5000 = 351.492 → 351.5 kg)", () => {
    const t = [load(tariff([airLine(), airLine({ id: "W12X", offer_id: "AO2", carrier: "Expressair", volume_divisor: "5000" })]))];
    const input = airInput(W12_CARGO);
    const r = price(input, t, ctx());
    if (r.kind !== "priced") throw new Error("expected priced");
    const byCarrier = Object.fromEntries(r.candidates.map((c) => [c.carrier, c]));
    expect(String(byCarrier["Linkair"]!.legs[0]!.quantities.air!.chargeable_kg)).toBe("293");
    const x = byCarrier["Expressair"]!;
    expect([x.legs[0]!.quantities.air!.chargeable_kg, x.legs[0]!.quantities.air!.divisor].map(String)).toEqual(["351.5", "5000"]);
    expect(view(lineOf(x, "AF"))).toEqual(["351.5", "2.95", "1036.93", null]); // Q300; Q500 at 500 kg would be 1,350.00
    expect(view(lineOf(x, "MYC"))).toEqual(["351.5", "1.1", "386.65", null]);
    expect(guardPricing(input, t, ctx(), r)).toEqual([]);
  });
  it("a BUY air line takes a { mode: AIR } margin rule (no lane ends)", () => {
    const rule: MarginRule = { id: "M-AIR", match: { mode: "AIR" }, kind: "MARKUP_ON_BUY", value: Dec.parse("0.10"), applies_to: ["FREIGHT"], priority: 0 };
    const t = [load(tariff([airLine({ price_kind: "BUY" })]))];
    const input = airInput(W12_CARGO);
    const r = price(input, t, ctx("EUR", [rule]));
    const o = priced(r);
    expect([toMajorString(lineOf(o, "AF").buy!), toMajorString(lineOf(o, "AF").sell), lineOf(o, "AF").receipt.margin_rule_id]).toEqual(["885.00", "973.50", "M-AIR"]);
    expect(toMajorString(o.totals.quote)).toBe("1434.91");
    expect(guardPricing(input, t, ctx("EUR", [rule]), r)).toEqual([]);
  });
  it("an air request on a lane with no air tariff → out_of_scope_lane", () => {
    const t = [load(tariff([airLine()]))];
    expect(price(airInput(W12_CARGO, "JNB", "LHR"), t, ctx())).toMatchObject({ kind: "unpriceable", reason: "out_of_scope_lane" });
    expect(price(airInput(W12_CARGO, "JNB", "LHR"), [], ctx())).toMatchObject({ kind: "unpriceable", reason: "out_of_scope_lane" });
  });
});

describe("guard — an air line recomputed by brute force over every break (P1b air T4)", () => {
  const input = airInput(W12_CARGO);
  const tariffs = [load(tariff([airLine()]))];
  const r = price(input, tariffs, ctx());
  /** Deep copy that keeps Dec values as Dec (structuredClone would make them plain objects). */
  const clone = <T,>(v: T): T => {
    if (v === null || typeof v !== "object" || v instanceof Dec) return v;
    if (Array.isArray(v)) return v.map(clone) as T;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)])) as T;
  };
  const mutate = (f: (o: RouteOption) => void) => {
    const copy = clone(r);
    if (copy.kind !== "priced") throw new Error("expected priced");
    f(copy.candidates[0]!);
    return checkInvariants(input, tariffs, ctx(), copy);
  };
  const af = (o: RouteOption) => lineOf(o, "AF");

  it("the unmutated copy is clean", () => {
    expect(mutate(() => {})).toEqual([]);
  });
  it("the chosen break (rate or receipt) → line_recompute", () => {
    expect(mutate((o) => { af(o).rate = Dec.parse("3.20"); })).toContain("line_recompute");
    expect(mutate((o) => { af(o).receipt.air!.weight_break!.break_min_kg = Dec.parse("100"); })).toEqual(["line_recompute"]);
  });
  it("the rated weight (quantity or receipt) → line_recompute", () => {
    expect(mutate((o) => { af(o).qty = Dec.parse("293"); })).toEqual(["line_recompute"]);
    expect(mutate((o) => { af(o).receipt.air!.weight_break!.rated_kg = Dec.parse("293"); })).toEqual(["line_recompute"]);
  });
  it("whether M applied, and the receipt's physical quantities → line_recompute", () => {
    expect(mutate((o) => { af(o).receipt.air!.weight_break!.minimum_applied = true; })).toEqual(["line_recompute"]);
    expect(mutate((o) => { af(o).clamped = "min"; })).toEqual(["line_recompute"]);
    expect(mutate((o) => { lineOf(o, "MYC").receipt.air!.chargeable_kg = Dec.parse("300"); })).toEqual(["line_recompute"]);
    expect(mutate((o) => { lineOf(o, "AWC").receipt.air!.divisor = Dec.parse("5000"); })).toEqual(["line_recompute"]);
    expect(mutate((o) => { delete (lineOf(o, "SCC").receipt as { air?: unknown }).air; })).toEqual(["line_recompute"]);
  });
  it("a surcharge quantity (fuel on the bumped 300 kg; screening on CW) → line_recompute", () => {
    expect(mutate((o) => { lineOf(o, "MYC").qty = Dec.parse("300"); })).toEqual(["line_recompute"]);
    expect(mutate((o) => { lineOf(o, "SCR").qty = Dec.parse("293"); })).toEqual(["line_recompute"]);
  });
  it("review A: the leg's air quantities are checked against the request (not only by re-running the engine)", () => {
    expect(mutate((o) => {
      const air = o.legs[0]!.quantities.air!;
      o.legs[0]!.quantities = { ...o.legs[0]!.quantities, air: { ...air, chargeable_kg: Dec.parse("250"), gross_kg: Dec.parse("100") } };
    })).toEqual(["line_recompute"]);
    expect(mutate((o) => { o.legs[0]!.quantities = { ...o.legs[0]!.quantities, air: { ...o.legs[0]!.quantities.air!, divisor: Dec.parse("5000") } }; })).toEqual(["line_recompute"]);
  });
  it("an amount → line_recompute (and the subtotal no longer adds up)", () => {
    expect(mutate((o) => { af(o).sell = { ...af(o).sell, minor: 93760n }; }).sort()).toEqual(["line_recompute", "subtotal_mismatch"]);
  });
});
