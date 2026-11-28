import { describe, it, expect } from "vitest";
import { Dec } from "../money/dec.js";
import { money, toMajorString } from "../money/money.js";
import type { MarginRule } from "../margin/margin.js";
import { loadTariff, type ChargeWire, type RateLineWire, type TariffWire } from "../tariff/model.js";
import { price } from "./engine.js";
import type { ChargeLine, PricingResult, RouteOption } from "./types.js";
import {
  band, fuelCharge, fuelIndex, ftlLine, ltlLine, MAUT, roadCtx, roadInput, roadTariff, statedKg, W1_CARGO, W6_FREIGHT, W7_TABLE,
} from "./road-fixtures.js";

/**
 * Diesel floater and tolls on road lines (P1b road R5, design §4). Numbers are the research's worked
 * examples W7, W8, W10, W11, W15, W16 and the composition W18 (docs/research/road-eu-pricing-worked-
 * examples.md); freight amounts and filler rows are INVENTED there or here.
 */

const load = (w: TariffWire) => {
  const r = loadTariff(w);
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.tariff;
};
const errs = (w: TariffWire) => {
  const r = loadTariff(w);
  return r.ok ? "" : r.errors.join("\n");
};
function priced(r: PricingResult): RouteOption {
  if (r.kind !== "priced") throw new Error(`expected priced, got ${r.reason}: ${r.detail}`);
  return r.candidates[0]!;
}
const lineOf = (o: RouteOption, id: string): ChargeLine => o.legs[0]!.lines.find((l) => l.receipt.charge_id === id)!;
const view = (l: ChargeLine) => [l.qty.toString(), l.rate.toString(), toMajorString(l.sell), l.clamped];

/** A groupage line whose freight is a flat €480.00 job rate (W7's INVENTED freight), plus `extra`. */
const flat480 = (extra: ChargeWire[]): RateLineWire => ltlLine({ charges: [{ ...W6_FREIGHT, min: undefined, bands: [band("0", "2500", "480.00", "PER_SHIPMENT")] }, ...extra] });
const fuelOn480 = (rule: unknown, index = fuelIndex(), over: Partial<ChargeWire> = {}) =>
  price(roadInput(statedKg("500")), [load(roadTariff([flat480([fuelCharge(rule, over)])]))], roadCtx({ fuel_indices: [index] }));
const fsc = (r: PricingResult) => lineOf(priced(r), "FSC");

describe("W7 — DSV-DE floater: WOB Germany 212.50 €/100 l → row 210.04–214.50", () => {
  it("groupage 15.0 % of €480.00 freight → €72.00; the receipt records the index, its period and the row", () => {
    const l = fsc(fuelOn480(W7_TABLE("groupage")));
    expect(view(l)).toEqual(["480", "0.15", "72.00", null]);
    const f = l.receipt.road!.fuel!;
    expect([f.series, String(f.index_value), f.unit, f.period, f.as_of, f.rule, String(f.pct), f.steps]).toEqual(["WOB-DE-DIESEL", "212.5", "EUR/100l", "KW49 2026", "2026-11-23", "TABLE", "15", null]);
    expect(f.row && [String(f.row.from), String(f.row.to)]).toEqual(["210.04", "214.5"]);
  });
  it("direct 26.0 % on an FTL lane: €480.00 → €124.80", () => {
    const t = [load(roadTariff([ftlLine({ charges: [{ id: "TRK", code: "TRK", description: "Full truck", category: "FREIGHT", basis: "PER_TRUCK", rate: "480.00", currency: "EUR" }, fuelCharge(W7_TABLE("direct"))] })]))];
    const r = price(roadInput(statedKg("500"), "FTL"), t, roadCtx({ fuel_indices: [fuelIndex()] }));
    expect(view(fsc(r))).toEqual(["480", "0.26", "124.80", null]);
  });
  it("edges: 116.18 → 4.0 % (€19.20); 116.19 → 4.5 % (€21.60) groupage, 5.0 % (€24.00) direct", () => {
    expect(view(fsc(fuelOn480(W7_TABLE("groupage"), fuelIndex("116.18"))))).toEqual(["480", "0.04", "19.20", null]);
    expect(view(fsc(fuelOn480(W7_TABLE("groupage"), fuelIndex("116.19"))))).toEqual(["480", "0.045", "21.60", null]);
    expect(view(fsc(fuelOn480(W7_TABLE("direct"), fuelIndex("116.19"))))).toEqual(["480", "0.05", "24.00", null]);
  });
  it("an overlap between rows still fails the load", () => {
    const overlap = { kind: "TABLE", resolution: "0.01", rows: [{ from: "100.00", to: "192.15", pct: "9.0" }, { from: "192.15", to: "214.50", pct: "15.0" }] };
    expect(errs(roadTariff([flat480([fuelCharge(overlap)])]))).toMatch(/fuel table rows overlap at 192.15/);
  });
  it("an index outside the table → tariff_config_error naming it", () => {
    for (const v of ["99.99", "214.51"]) {
      expect(fuelOn480(W7_TABLE("groupage"), fuelIndex(v))).toMatchObject({ kind: "unpriceable", reason: "tariff_config_error", detail: `fuel index ${v} EUR/100l is outside the table of charge 'FSC'` });
    }
  });
});

describe("fuel-table gaps load and are named at quote time (review A M4)", () => {
  /** DSV-DE as published around its gap: rows end 192.14 and restart 192.16 (the percentages are FILLER). */
  const dsvDe = (between_rows?: "LOWER" | "UPPER") => ({
    kind: "TABLE", resolution: "0.01", ...(between_rows ? { between_rows } : {}),
    rows: [
      { from: "100.00", to: "116.18", pct: "4.0" }, { from: "116.19", to: "192.14", pct: "9.0" },
      { from: "192.16", to: "210.03", pct: "9.5" }, { from: "210.04", to: "214.50", pct: "15.0" },
    ],
  });
  it("the published table loads; 212.50 → 15.0 % as before", () => {
    expect(errs(roadTariff([flat480([fuelCharge(dsvDe())])]))).toBe("");
    const l = fsc(fuelOn480(dsvDe()));
    expect([l.rate.toString(), l.receipt.road!.fuel!.between_rows]).toEqual(["0.15", null]);
  });
  it("192.15 sits in the gap → tariff_config_error naming it, when the table states no rule", () => {
    expect(fuelOn480(dsvDe(), fuelIndex("192.15"))).toMatchObject({ kind: "unpriceable", reason: "tariff_config_error", detail: "fuel index 192.15 EUR/100l falls between rows 192.14 and 192.16 of charge 'FSC', and the table states no rule for it" });
  });
  it("with between_rows the gap prices per the declared rule, and the receipt says so", () => {
    const lower = fsc(fuelOn480(dsvDe("LOWER"), fuelIndex("192.15")));
    expect([lower.rate.toString(), lower.receipt.road!.fuel!.between_rows, String(lower.receipt.road!.fuel!.row!.to)]).toEqual(["0.09", "LOWER", "192.14"]);
    const upper = fsc(fuelOn480(dsvDe("UPPER"), fuelIndex("192.15")));
    expect([upper.rate.toString(), upper.receipt.road!.fuel!.between_rows, String(upper.receipt.road!.fuel!.row!.from)]).toEqual(["0.095", "UPPER", "192.16"]);
  });
  it("DSV-PL's 'more than 2 %' is UPPER on its integer rows: 5,100.00 → 0.00 %; 5,100.01 → 0.60 %; 7,129.48 → 12.60 %", () => {
    const rows = [{ from: "0", to: "5100", pct: "0" }, ...Array.from({ length: 21 }, (_, i) => ({ from: String(5101 + 100 * i), to: String(5200 + 100 * i), pct: (0.6 * (i + 1)).toFixed(2) }))];
    const table = { kind: "TABLE", resolution: "0.01", between_rows: "UPPER", rows };
    const at = (p: string) => fsc(fuelOn480(table, fuelIndex(p, { series: "ORLEN-ON", unit: "PLN/m3" }), { fuel: { series: "ORLEN-ON", unit: "PLN/m3", rule: table } as never }));
    expect([at("5100.00"), at("5100.01"), at("7129.48"), at("7100.50")].map((l) => toMajorString(l.sell))).toEqual(["0.00", "2.88", "60.48", "60.48"]);
    expect([at("5100.00").receipt.road!.fuel!.between_rows, at("5100.01").receipt.road!.fuel!.between_rows]).toEqual([null, "UPPER"]);
  });
  it("an index in one offer's gap excludes that offer only; another carrier still quotes", () => {
    const two = [load(roadTariff([
      flat480([fuelCharge(dsvDe())]),
      { ...flat480([fuelCharge(W7_TABLE("groupage"))]), id: "G2", offer_id: "G2", carrier: "Elbroad" },
    ]))];
    const r = price(roadInput(statedKg("500")), two, roadCtx({ fuel_indices: [fuelIndex("192.15")] }));
    expect(r.kind === "priced" && r.candidates.map((c) => c.carrier)).toEqual(["Elbroad"]);
    expect(r.trace.excluded).toContainEqual({ key: "TR/Linkroad/G1", reason: "fuel_index_between_rows" });
  });
  it("between_rows is a TABLE field with LOWER or UPPER", () => {
    expect(errs(roadTariff([flat480([fuelCharge({ ...dsvDe(), between_rows: "NEAREST" })])]))).toMatch(/between_rows/);
  });
});

describe("the fuel index snapshot: configured, in the rule's unit, and fresh (like FX)", () => {
  it("no index for the rule's series → tariff_config_error", () => {
    expect(fuelOn480(W7_TABLE("groupage"), fuelIndex("212.50", { series: "WOB-EU27" }))).toMatchObject({ reason: "tariff_config_error", detail: "no fuel index 'WOB-DE-DIESEL' is configured" });
  });
  it("another unit → tariff_config_error", () => {
    expect(fuelOn480(W7_TABLE("groupage"), fuelIndex("2125", { unit: "EUR/1000l" }))).toMatchObject({ reason: "tariff_config_error", detail: "fuel index 'WOB-DE-DIESEL' is in EUR/1000l, the rule of charge 'FSC' in EUR/100l" });
  });
  it("older than the rule's maximum age (default 7 days) or dated after the quote → tariff_config_error; a monthly rule may allow more", () => {
    expect(fuelOn480(W7_TABLE("groupage"), fuelIndex("212.50", { as_of: "2026-11-19" }))).toMatchObject({ reason: "tariff_config_error", detail: "fuel index 'WOB-DE-DIESEL' of 2026-11-19 is stale relative to 2026-11-27 (max 7 days)" });
    expect(fuelOn480(W7_TABLE("groupage"), fuelIndex("212.50", { as_of: "2026-11-28" }))).toMatchObject({ reason: "tariff_config_error", detail: "fuel index 'WOB-DE-DIESEL' of 2026-11-28 is future relative to 2026-11-27 (max 7 days)" });
    const monthly = fuelOn480(W7_TABLE("groupage"), fuelIndex("212.50", { as_of: "2026-11-01" }), { fuel: { series: "WOB-DE-DIESEL", unit: "EUR/100l", max_age_days: 31, rule: W7_TABLE("groupage") } as never });
    expect(toMajorString(fsc(monthly).sell)).toBe("72.00");
  });
  it("the index is taken at quoting time (H4): a forward rate for cargo ready 21 days after the index still uses it", () => {
    // Tariff from 7 Dec, cargo ready 14 Dec, quoted 27 Nov on the index of 23 Nov (stale on 14 Dec).
    const forward = load(roadTariff([flat480([fuelCharge(W7_TABLE("groupage"))])], { valid_from: "2026-12-07" }));
    const r = price({ ...roadInput(statedKg("500")), ready_date: "2026-12-14" }, [forward], roadCtx({ fuel_indices: [fuelIndex()] }));
    expect(fsc(r).receipt.road?.fuel?.as_of).toBe("2026-11-23");
    expect(toMajorString(fsc(r).sell)).toBe("72.00"); // 15.0 % of 480.00, as W7
  });
});

describe("W8 — ex-Schenker step rule: 4.0 % + ⌊Δ/4⌋ × 0.5 (groupage) or × 1.0 (direct), Δ = (P/92 − 1) × 100", () => {
  const step = (step_pct: string) => ({ kind: "STEP", base_index: "92.00", increment_pct: "4", start_pct: "4.0", step_pct, boundary: "INCLUSIVE" });
  const at = (p: string, step_pct: string) => fsc(fuelOn480(step(step_pct), fuelIndex(p, { series: "DESTATIS-DIESEL", period: "2026-10", as_of: "2026-11-25" }), { fuel: { series: "DESTATIS-DIESEL", unit: "EUR/100l", rule: step(step_pct) } as never }));
  it("Oct 2026 P 183.31 → Δ 99.25 → 24 steps → 16.0 % groupage (€76.80) / 28.0 % direct (€134.40)", () => {
    expect(view(at("183.31", "0.5"))).toEqual(["480", "0.16", "76.80", null]);
    expect(view(at("183.31", "1.0"))).toEqual(["480", "0.28", "134.40", null]);
    expect([at("183.31", "0.5").receipt.road!.fuel!.steps, at("183.31", "0.5").receipt.road!.fuel!.row]).toEqual([24, null]);
  });
  it("Nov 2025 P 128.78 → Δ 39.978 → 9 steps (not 10: Δ is not rounded) → 8.5 % / 13.0 %", () => {
    expect(view(at("128.78", "0.5"))).toEqual(["480", "0.085", "40.80", null]);
    expect(view(at("128.78", "1.0"))).toEqual(["480", "0.13", "62.40", null]);
    expect(at("128.78", "0.5").receipt.road!.fuel!.steps).toBe(9);
  });
});

describe("W10 — DSV-PL step: +0.60 pt per 2 % above 5,000 PLN/m³, only when 'more than 2 %'", () => {
  const step = { kind: "STEP", base_index: "5000", increment_pct: "2", start_pct: "0", step_pct: "0.60", boundary: "EXCLUSIVE" };
  const at = (p: string) => fsc(fuelOn480(step, fuelIndex(p, { series: "ORLEN-ON", unit: "PLN/m3", period: "2026-11 H2" }), { fuel: { series: "ORLEN-ON", unit: "PLN/m3", rule: step } as never }));
  it("7,129.48 → row 7,101–7,200 → 21 steps → 12.60 % (€60.48)", () => {
    expect(view(at("7129.48"))).toEqual(["480", "0.126", "60.48", null]);
    expect(at("7129.48").receipt.road!.fuel!.steps).toBe(21);
  });
  it("5,100.00 is not more than 2 % → 0.00 %; 5,100.01 → 0.60 % (the prose closes the table's integer gap)", () => {
    expect(view(at("5100.00"))).toEqual(["480", "0", "0.00", null]);
    expect(view(at("5100.01"))).toEqual(["480", "0.006", "2.88", null]);
  });
  it("floor at 0 % below the base", () => {
    expect(view(at("4000"))).toEqual(["480", "0", "0.00", null]);
  });
});

describe("W11 — GEIS international: whole-number index bands", () => {
  const geis = (rows: { from: string; to: string; pct: string }[]) => ({ kind: "TABLE", resolution: "1", rows });
  const rows = [{ from: "1201", to: "1300", pct: "27" }, { from: "1301", to: "1400", pct: "28" }, { from: "1401", to: "1500", pct: "29" }]; // 27 and 29 are FILLER
  it("October 2026 EU average 1,345.72 €/1000 l → band 1301–1400 → 28 % for November (€134.40)", () => {
    const r = fuelOn480(geis(rows), fuelIndex("1345.72", { series: "WOB-EU27", unit: "EUR/1000l", period: "2026-10" }), { fuel: { series: "WOB-EU27", unit: "EUR/1000l", rule: geis(rows) } as never });
    expect(view(fsc(r))).toEqual(["480", "0.28", "134.40", null]);
  });
  it("520.00 has no row (501–550 is missing): the table loads, and that index → tariff_config_error naming the gap", () => {
    const holed = geis([{ from: "451", to: "500", pct: "10" }, { from: "551", to: "600", pct: "11" }]);
    const r = fuelOn480(holed, fuelIndex("520.00", { series: "WOB-EU27", unit: "EUR/1000l", period: "2026-10" }), { fuel: { series: "WOB-EU27", unit: "EUR/1000l", rule: holed } as never });
    expect(r).toMatchObject({ kind: "unpriceable", reason: "tariff_config_error", detail: "fuel index 520 EUR/1000l falls between rows 500 and 551 of charge 'FSC', and the table states no rule for it" });
  });
});

describe("W15 — DE Maut pass-on by PLZ zone (DHL-BE): € per 100 kg chargeable weight, capped", () => {
  // BE → DE lines with a 24,000 kg limit so W15's 20,000 kg is groupage-priceable (rates INVENTED).
  const wide = (destination: string, id: string) => ltlLine({
    id, offer_id: id, origin: { zone: "BE" }, destination: { zone: destination }, chargeable_weight: { kg_per_m3: "330" }, groupage_limits: { max_cw_kg: "24000" },
    charges: [{ ...W6_FREIGHT, bands: [band("0", "24000", "5.00")] }, MAUT],
  });
  const t = [load(roadTariff([wide("DE-2", "G-BE-DE2"), wide("DE-4", "G-BE-DE4")]))];
  const maut = (kg: string, destination = "DE-60311") => lineOf(priced(price(roadInput(statedKg(kg), "LTL", "BE-1000", destination), t, roadCtx())), "MAUT");
  it("DE 60311 → Zone 2 → €0.42 per 100 kg: 800 kg → €3.36", () => {
    expect(view(maut("800"))).toEqual(["8", "0.42", "3.36", null]);
    expect(maut("800").receipt.road!.toll).toEqual({ zone_table: "DE-MAUT", zone: "MAUT-2" });
  });
  it("20,000 kg → 84.00 → the €79.00 maximum", () => {
    expect(view(maut("20000"))).toEqual(["200", "0.42", "79.00", "max"]);
  });
  it("DE 01067 → prefix '01' (the leading zero kept) → Zone 4 at €0.75: 800 kg → €6.00", () => {
    expect(view(maut("800", "DE-01067"))).toEqual(["8", "0.75", "6.00", null]);
    expect(maut("800", "DE-01067").receipt.road!.toll).toEqual({ zone_table: "DE-MAUT", zone: "MAUT-4" });
  });
});

describe("W16 shape — a toll as a % of freight with a minimum (DHL-DK; EUR here, DKK is not a supported currency)", () => {
  const truck = (rate: string, toll: Partial<ChargeWire>) => [load(roadTariff([ftlLine({ charges: [
    { id: "TRK", code: "TRK", description: "Full truck", category: "FREIGHT", basis: "PER_TRUCK", rate, currency: "EUR" },
    { id: "RTX", code: "RTX", description: "Road tax", category: "SURCHARGE", basis: "PCT_OF", percent_of: ["TRK"], currency: "EUR", rate: "0", ...toll },
  ] })]))];
  const rtx = (rate: string, toll: Partial<ChargeWire>) => lineOf(priced(price(roadInput(statedKg("650"), "FTL"), truck(rate, toll), roadCtx())), "RTX");
  it("7.00 % of €1,200.00 → €84.00; 2.5 % of €180.00 = €4.50 → the €9.50 minimum", () => {
    expect(view(rtx("1200.00", { rate: "0.07" }))).toEqual(["1200", "0.07", "84.00", null]);
    expect(view(rtx("180.00", { rate: "0.025", min: "9.50" }))).toEqual(["180", "0.025", "9.50", "min"]);
  });
});

describe("W18 — groupage end to end (ALL RATES INVENTED): NL 5928 → DE 60311, W1 cargo", () => {
  const line = (maut: ChargeWire = MAUT) => ltlLine({ charges: [W6_FREIGHT, fuelCharge(W7_TABLE("groupage")), maut] });
  const run = (maut?: ChargeWire) => priced(price(roadInput(W1_CARGO), [load(roadTariff([line(maut)]))], roadCtx({ fuel_indices: [fuelIndex()] })));
  it("CW 1,480 → 1,500 kg → freight 142.50; fuel 15.0 % on freight only → 21.375 → 21.38; DE Maut 15 × 0.42 → 6.30 (not fuel-bearing): total 170.18", () => {
    const o = run();
    expect(view(lineOf(o, "FRT"))).toEqual(["15", "9.5", "142.50", null]);
    expect(view(lineOf(o, "FSC"))).toEqual(["142.5", "0.15", "21.38", null]);
    expect(view(lineOf(o, "MAUT"))).toEqual(["15", "0.42", "6.30", null]);
    expect(toMajorString(o.totals.quote)).toBe("170.18");
  });
  it("a toll the tariff marks fuel-bearing joins the fuel base: 15 % of 148.80 = 22.32 → total 171.12", () => {
    const o = run({ ...MAUT, fuel_bearing: true });
    expect(view(lineOf(o, "FSC"))).toEqual(["148.8", "0.15", "22.32", null]);
    expect(toMajorString(o.totals.quote)).toBe("171.12");
  });
});

describe("fuel and toll charges load fail-closed", () => {
  const fee = (over: Partial<ChargeWire> = {}): ChargeWire => ({ id: "FEE", code: "FEE", description: "Fee", category: "LOCAL", basis: "PER_SHIPMENT", rate: "10", currency: "EUR", ...over });
  const ltlWith = (...extra: ChargeWire[]) => roadTariff([ltlLine({ charges: [W6_FREIGHT, ...extra] })]);
  it("a FUEL_INDEX charge: road lines only, no rate of its own, a fuel rule, at most one per line, and something fuel-bearing to apply to", () => {
    const sea: TariffWire = { ...roadTariff([]), lines: [{ id: "S", offer_id: "O", mode: "LCL", carrier: "C", origin: { unlocode: "NLRTM" }, destination: { unlocode: "DEHAM" }, priority: 0, price_kind: "SELL", source_ref: "s", charges: [fee({ basis: "PER_WM" }), fuelCharge(W7_TABLE("groupage"))] }] };
    expect(errs(sea)).toMatch(/FUEL_INDEX is not valid for LCL/);
    expect(errs(ltlWith(fuelCharge(W7_TABLE("groupage"), { rate: "0.15" })))).toMatch(/must not set rate/);
    expect(errs(ltlWith(fuelCharge(W7_TABLE("groupage"), { fuel: undefined })))).toMatch(/a FUEL_INDEX charge needs a fuel rule/);
    expect(errs(ltlWith(fuelCharge(W7_TABLE("groupage")), fuelCharge(W7_TABLE("groupage"), { id: "FSC2" })))).toMatch(/at most one FUEL_INDEX charge/);
    expect(errs(roadTariff([ltlLine({ charges: [{ ...W6_FREIGHT, fuel_bearing: false }, fuelCharge(W7_TABLE("groupage"))] })]))).toMatch(/no fuel-bearing charge/);
  });
  it("fuel_bearing: road lines only, never on the fuel charge itself or a shipment-level charge", () => {
    const sea: TariffWire = { ...roadTariff([]), lines: [{ id: "S", offer_id: "O", mode: "LCL", carrier: "C", origin: { unlocode: "NLRTM" }, destination: { unlocode: "DEHAM" }, priority: 0, price_kind: "SELL", source_ref: "s", charges: [fee({ basis: "PER_WM", fuel_bearing: true })] }] };
    expect(errs(sea)).toMatch(/fuel_bearing is only valid on road lines/);
    expect(errs(ltlWith(fuelCharge(W7_TABLE("groupage"), { fuel_bearing: true })))).toMatch(/cannot be fuel-bearing itself/);
    expect(errs(ltlWith(fee({ fuel_bearing: true }), fuelCharge(W7_TABLE("groupage"))))).toMatch(/a shipment-level charge cannot be fuel-bearing/);
  });
  it("fuel rules: a step needs a base and an increment above 0; table rows ascend, only the last may be open", () => {
    const step = { kind: "STEP", base_index: "92", increment_pct: "4", start_pct: "4", step_pct: "0.5", boundary: "INCLUSIVE" };
    expect(errs(ltlWith(fuelCharge({ ...step, base_index: "0" })))).toMatch(/base_index must be > 0/);
    expect(errs(ltlWith(fuelCharge({ ...step, increment_pct: "0" })))).toMatch(/increment_pct must be > 0/);
    expect(errs(ltlWith(fuelCharge({ kind: "TABLE", resolution: "0.01", rows: [{ from: "100", pct: "4" }, { from: "116.19", to: "200", pct: "5" }] })))).toMatch(/only the last fuel table row may be open-ended/);
    expect(errs(ltlWith(fuelCharge({ kind: "TABLE", resolution: "0.01", rows: [{ from: "120", to: "110", pct: "4" }] })))).toMatch(/ends before it starts/);
    expect(errs(ltlWith(fuelCharge({ kind: "TABLE", resolution: "0", rows: [{ from: "100", to: "110", pct: "4" }] })))).toMatch(/resolution must be > 0/);
  });
  it("a PER_100KG_ZONE toll: LTL only, a known zone table, a rate for exactly its zones", () => {
    expect(errs(roadTariff([ftlLine({ charges: [...ftlLine().charges, MAUT] })]))).toMatch(/PER_100KG_ZONE is not valid for FTL/);
    expect(errs(ltlWith({ ...MAUT, zone_table: "NOPE" }))).toMatch(/unknown zone table 'NOPE'/);
    expect(errs(ltlWith({ ...MAUT, zone_rates: { "MAUT-2": "0.42" } }))).toMatch(/no rate for zone 'MAUT-4'/);
    expect(errs(ltlWith({ ...MAUT, zone_rates: { "MAUT-2": "0.42", "MAUT-4": "0.75", "DE-2": "1" } }))).toMatch(/zone 'DE-2' is not in zone table 'DE-MAUT'/);
    expect(errs(ltlWith({ ...MAUT, rate: "0.42" }))).toMatch(/must not set rate/);
    expect(errs(ltlWith(fee({ zone_table: "DE-MAUT" })))).toMatch(/zone_table and zone_rates are only valid on a PER_100KG_ZONE charge/);
  });
});

describe("P1b road final review — the diesel % holds on the freight the customer sees", () => {
  const W18_BUY = ltlLine({ price_kind: "BUY", charges: [W6_FREIGHT, fuelCharge(W7_TABLE("groupage")), MAUT] });
  const markup = (applies_to: MarginRule["applies_to"]): MarginRule => ({ id: "M-LTL", match: { mode: "LTL" }, kind: "MARKUP_ON_BUY", value: Dec.parse("0.18"), applies_to, priority: 0 });
  const w18 = (wire: RateLineWire, rules: MarginRule[]) => priced(price(roadInput(W1_CARGO), [load(roadTariff([wire]))], roadCtx({ fuel_indices: [fuelIndex()], margin_rules: rules })));
  const amounts = (l: ChargeLine) => [l.buy && toMajorString(l.buy), toMajorString(l.sell)];

  it("BUY under an 18 % markup: sell freight 168.15 → diesel 15.0 % of it = 25.22, one rounding (not 21.38 marked up = 25.23)", () => {
    const o = w18(W18_BUY, [markup(["FREIGHT", "SURCHARGE"])]);
    expect([amounts(lineOf(o, "FRT")), amounts(lineOf(o, "FSC")), amounts(lineOf(o, "MAUT"))]).toEqual([["142.50", "168.15"], ["21.38", "25.22"], ["6.30", "7.43"]]);
    const fsc = lineOf(o, "FSC");
    expect([fsc.receipt.road!.fuel!.sell_base, String(fsc.receipt.road!.fuel!.pct), fsc.receipt.margin_rule_id]).toEqual([money(16815n, "EUR"), "15", "M-LTL"]);
  });
  it("a markup on freight only: the diesel line follows its base — 15.0 % of 168.15 = 25.22 (was the carrier's 21.38); the toll stays at cost", () => {
    const o = w18(W18_BUY, [markup(["FREIGHT"])]);
    expect([amounts(lineOf(o, "FSC")), amounts(lineOf(o, "MAUT")), lineOf(o, "FSC").receipt.margin_rule_id]).toEqual([["21.38", "25.22"], ["6.30", "6.30"], "M-LTL"]);
  });
  it("a SELL tariff: the base is the freight's own price — 15.0 % of 142.50 = 21.38, as before", () => {
    const fsc = lineOf(w18(ltlLine({ charges: [W6_FREIGHT, fuelCharge(W7_TABLE("groupage")), MAUT] }), []), "FSC");
    expect([amounts(fsc), fsc.receipt.road!.fuel!.sell_base, fsc.receipt.margin_rule_id]).toEqual([[null, "21.38"], money(14250n, "EUR"), null]);
  });
  it("a FUEL_INDEX charge must not set min or max: the % is the whole charge, so the stated % holds", () => {
    expect(errs(roadTariff([flat480([fuelCharge(W7_TABLE("groupage"), { min: "10.00" })])]))).toMatch(/a FUEL_INDEX charge must not set min or max/);
    expect(errs(roadTariff([flat480([fuelCharge(W7_TABLE("groupage"), { max: "90.00" })])]))).toMatch(/a FUEL_INDEX charge must not set min or max/);
  });
});
