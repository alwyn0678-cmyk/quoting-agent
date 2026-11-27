import { describe, it, expect } from "vitest";
import { toMajorString } from "../money/money.js";
import { loadTariff, type RateLineWire, type TariffWire } from "../tariff/model.js";
import { price } from "./engine.js";
import type { ChargeLine, PricingResult, RouteOption } from "./types.js";
import { band, ftlLine, ltlLine, pallet, roadCargo, roadCtx, roadInput, roadTariff, statedKg, W1_CARGO, W6_FREIGHT } from "./road-fixtures.js";

/**
 * Road pricing end to end (P1b road R4, design §4): chargeable weight per rate line → band → floor →
 * minimum; groupage limits; FTL lanes. Numbers are the research's worked examples (W1, W6; rates INVENTED).
 */

const load = (w: TariffWire) => {
  const r = loadTariff(w);
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.tariff;
};
function priced(r: PricingResult): RouteOption {
  if (r.kind !== "priced") throw new Error(`expected priced, got ${r.reason}: ${r.detail}`);
  return r.candidates[0]!;
}
const freightOf = (o: RouteOption): ChargeLine => o.legs[0]!.lines.find((l) => l.receipt.charge_id === "FRT")!;
const W6 = [load(roadTariff([ltlLine()]))];
const freightAt = (kg: string, tariffs = W6) => freightOf(priced(price(roadInput(statedKg(kg)), tariffs, roadCtx())));
const view = (l: ChargeLine) => [l.qty.toString(), l.rate.toString(), toMajorString(l.sell), l.clamped];

describe("W6 — band floor (CARRIER_FLOOR): never less than the top of the band below", () => {
  it("300 kg → 300 × 12.00 / 100 = 36.00 → minimum 45.00", () => {
    expect(view(freightAt("300"))).toEqual(["3", "12", "45.00", "min"]);
    expect(freightAt("300").receipt.road!.band).toMatchObject({ floor_applied: false, minimum_applied: true });
  });
  it("870 kg → 900 kg (next 100 kg) → 108.00", () => {
    expect(view(freightAt("870"))).toEqual(["9", "12", "108.00", null]);
  });
  it("1,150 kg → 1,200 kg → band B 12 × 9.50 = 114.00 < floor 10 × 12.00 = 120.00 → 120.00", () => {
    const l = freightAt("1150");
    expect(view(l)).toEqual(["12", "9.5", "120.00", "min"]);
    const b = l.receipt.road!.band!;
    expect([b.from_kg, b.to_kg, b.basis, b.floor_applied, b.minimum_applied].map(String)).toEqual(["1001", "2500", "PER_100KG", "true", "false"]);
    expect(String(l.receipt.road!.cw!.chargeable_kg)).toBe("1200");
  });
  it("1,290 kg → 1,300 kg → 123.50 (band B above the floor)", () => {
    expect(view(freightAt("1290"))).toEqual(["13", "9.5", "123.50", null]);
  });
  it("crossover 120.00 ÷ 9.50 = 12.63 → 1,263 kg: on whole-kg weights 1,263 kg still pays the floor, 1,264 kg its own 120.08", () => {
    const wholeKg = [load(roadTariff([ltlLine({ chargeable_weight: { kg_per_m3: "330", kg_per_ldm: "1850" } })]))];
    expect(view(freightAt("1263", wholeKg))).toEqual(["12.63", "9.5", "120.00", "min"]);
    expect(view(freightAt("1264", wholeKg))).toEqual(["12.64", "9.5", "120.08", null]);
  });
  it("a per-shipment (job-rate) band is its rate; the band above it is floored at that rate", () => {
    const job = [load(roadTariff([ltlLine({ charges: [{ ...W6_FREIGHT, min: undefined, bands: [band("0", "300", "60.00", "PER_SHIPMENT"), band("301", "2500", "12.00")] }] })]))];
    expect(view(freightAt("250", job))).toEqual(["1", "60", "60.00", null]);
    expect(view(freightAt("350", job))).toEqual(["4", "12", "60.00", "min"]); // 400 kg × 12.00 = 48.00 < 60.00
    expect(freightAt("350", job).receipt.road!.band).toMatchObject({ floor_applied: true, minimum_applied: false });
    expect(view(freightAt("600", job))).toEqual(["6", "12", "72.00", null]);
  });
  it("the first band has no band below it: 1,000 kg → 10 × 12.00 = 120.00, neither floor nor minimum", () => {
    expect(view(freightAt("1000"))).toEqual(["10", "12", "120.00", null]);
    expect(freightAt("1000").receipt.road!.band).toMatchObject({ floor_applied: false, minimum_applied: false });
  });
});

describe("the floor chains (review A L2): a charge never falls as the weight rises", () => {
  // A steep first band (20.00), then 9.00 and 8.00 per 100 kg: band B's top is 180.00, below band A's 200.00.
  const steep = [load(roadTariff([ltlLine({ chargeable_weight: { kg_per_m3: "330", kg_per_ldm: "1850" }, charges: [{ ...W6_FREIGHT, min: undefined, bands: [band("0", "1000", "20.00"), band("1001", "2000", "9.00"), band("2001", "2500", "8.00")] }] })]))];
  it("2,000 kg → 200.00 (band A's top), and 2,001 kg → still 200.00, not band B's 180.00", () => {
    expect(view(freightAt("2000", steep))).toEqual(["20", "9", "200.00", "min"]);
    expect(view(freightAt("2001", steep))).toEqual(["20.01", "8", "200.00", "min"]);
    expect(freightAt("2001", steep).receipt.road!.band).toMatchObject({ floor_applied: true });
  });
  it("swept over every 7 kg to 2,500 kg, the freight is non-decreasing", () => {
    let last = 0n;
    for (let kg = 1; kg <= 2500; kg += 7) {
      const minor = freightAt(String(kg), steep).sell.minor;
      expect(minor >= last, `${kg} kg`).toBe(true);
      last = minor;
    }
  });
});

describe("W1 on a groupage line: the chargeable weight decides the band", () => {
  it("CW 1,480 kg (LDM) → 1,500 kg → band B 15 × 9.50 = 142.50; the receipt records every CW figure", () => {
    const o = priced(price(roadInput(W1_CARGO), W6, roadCtx()));
    expect(view(freightOf(o))).toEqual(["15", "9.5", "142.50", null]);
    const cw = freightOf(o).receipt.road!.cw!;
    expect([cw.actual_kg, cw.volume_kg, cw.ldm, cw.ldm_kg, cw.chargeable_kg].map(String)).toEqual(["800", "1140.48", "0.8", "1480", "1500"]);
    expect(String(o.legs[0]!.quantities.road!.chargeable_kg)).toBe("1500");
    expect([o.legs[0]!.origin, o.legs[0]!.destination, toMajorString(o.totals.quote)]).toEqual(["NL-5928", "DE-60311", "142.50"]);
  });
});

describe("groupage limits: LTL above every limit → request_too_large", () => {
  it("CW 2,600 kg on a line limited to 2,500 kg → request_too_large, naming the weight and the limit", () => {
    const r = price(roadInput(statedKg("2600")), W6, roadCtx());
    expect(r).toMatchObject({ kind: "unpriceable", reason: "request_too_large" });
    if (r.kind === "unpriceable") expect(r.detail).toBe("the shipment (chargeable weight 2600 kg) is above the groupage limit of every LTL rate (2500 kg)");
  });
  it("a loading-metre limit counts too (4 non-stackable pallets = 1.6 ldm > 1.2 ldm, at 3,000 kg within 4,000 kg)", () => {
    const t = [load(roadTariff([ltlLine({ groupage_limits: { max_cw_kg: "4000", max_ldm: "1.2" }, charges: [{ ...W6_FREIGHT, bands: [band("0", "1000", "12.00"), band("1001", "4000", "9.50")] }] })]))];
    const r = price(roadInput(roadCargo([pallet(4, "120", "80", "100", "50", false)])), t, roadCtx());
    expect(r).toMatchObject({ kind: "unpriceable", reason: "request_too_large" });
    if (r.kind === "unpriceable") expect(r.detail).toBe("the shipment (chargeable weight 3000 kg, 1.6 loading metres) is above the groupage limit of every LTL rate (4000 kg / 1.2 ldm)");
  });
  it("another carrier whose limit holds still quotes; the one over its limit is excluded in the trace", () => {
    const t = [load(roadTariff([
      ltlLine({ groupage_limits: { max_cw_kg: "2000" }, charges: [{ ...W6_FREIGHT, bands: [band("0", "1000", "12.00"), band("1001", "2000", "9.50")] }] }),
      ltlLine({ id: "G2", offer_id: "G2", carrier: "Elbroad", groupage_limits: { max_cw_kg: "4000" }, charges: [{ ...W6_FREIGHT, bands: [band("0", "1000", "13.00"), band("1001", "4000", "10.00")] }] }),
    ]))];
    const r = price(roadInput(statedKg("2400")), t, roadCtx());
    expect(r.kind === "priced" && r.candidates.map((c) => [c.carrier, toMajorString(c.totals.quote)])).toEqual([["Elbroad", "240.00"]]);
    expect(r.trace.excluded).toContainEqual({ key: "TR/Linkroad/G1", reason: "groupage_limit" });
  });
});

describe("stackability unknown: priced when it cannot matter, asked when it decides the weight (D2)", () => {
  it("unknown and decisive (W1's pallets at 120 cm, low enough to stack two-high: 800 kg stacked, 1,480 → 1,500 kg not) → missing_required_field naming stackable", () => {
    const r = price(roadInput(roadCargo([pallet(2, "120", "80", "120", "400", null)])), W6, roadCtx());
    expect(r).toMatchObject({ kind: "unpriceable", reason: "missing_required_field", missing_fields: ["stackable"] });
    if (r.kind === "unpriceable") expect(r.detail).toBe("whether the goods can be stacked changes the chargeable weight (800 kg stacked, 1500 kg not)");
  });
  it("unknown but irrelevant (heavy pallets: 1,800 kg either way) → priced", () => {
    const o = priced(price(roadInput(roadCargo([pallet(2, "120", "80", "100", "900", null)])), W6, roadCtx()));
    expect([String(o.legs[0]!.quantities.road!.chargeable_kg), o.legs[0]!.quantities.road!.stackability]).toEqual(["1800", "UNKNOWN_SAME_BOTH_WAYS"]);
  });
});

describe("FTL: zone → zone lane flat rate per truck", () => {
  const t = [load(roadTariff([ltlLine(), ftlLine()]))];
  it("NL-5928 → DE-60311 FTL → one truck at 850.00; no chargeable weight needed", () => {
    const o = priced(price(roadInput(statedKg("500"), "FTL"), t, roadCtx()));
    expect(o.legs[0]!.lines.map(view)).toEqual([["1", "850", "850.00", null]]);
    expect(o.legs[0]!.quantities.road).toBeUndefined();
    expect(o.legs[0]!.lines[0]!.receipt.road).toBeUndefined();
  });
  it("FTL without a lane rate → out_of_scope_lane (per-km pricing is not invented, D11)", () => {
    const r = price(roadInput(statedKg("500"), "FTL", "NL-5928", "DE-34117"), [load(roadTariff([ltlLine(), ftlLine({ destination: { zone: "DE-4" } })]))], roadCtx());
    expect(r).toMatchObject({ kind: "unpriceable", reason: "out_of_scope_lane", detail: "no FTL lane rate for NL-5928 → DE-34117" });
  });
});

describe("no zone → out_of_scope_lane with the door named", () => {
  it("DE-99999 is in no destination zone of any LTL line", () => {
    expect(price(roadInput(statedKg("500"), "LTL", "NL-5928", "DE-99999"), W6, roadCtx())).toMatchObject({ kind: "unpriceable", reason: "out_of_scope_lane", detail: "no zone for DE 99999" });
  });
  it("a door in a zone that no rate line serves (DE-01067, zone DE-4) is a lane without a rate", () => {
    expect(price(roadInput(statedKg("500"), "LTL", "NL-5928", "DE-01067"), W6, roadCtx())).toMatchObject({ reason: "out_of_scope_lane", detail: "no LTL rate for NL-5928 → DE-01067" });
  });
  it("no road tariff at all → out_of_scope_lane", () => {
    expect(price(roadInput(statedKg("500")), [], roadCtx())).toMatchObject({ reason: "out_of_scope_lane" });
  });
});

describe("road lines that are not LTL-shaped are not mixed in", () => {
  it("an LTL request ignores FTL lines and vice versa", () => {
    const lines: RateLineWire[] = [ftlLine()];
    expect(price(roadInput(statedKg("500")), [load(roadTariff(lines))], roadCtx())).toMatchObject({ reason: "out_of_scope_lane" });
  });
});
