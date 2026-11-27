import { describe, it, expect } from "vitest";
import { loadTariff, type TariffWire } from "../tariff/model.js";
import { price } from "./engine.js";
import type { PricingResult } from "./types.js";
import { band, ftlLine, ltlLine, pallet, roadCargo, roadCtx, roadInput, roadTariff, statedKg, W6_FREIGHT } from "./road-fixtures.js";

/**
 * What fits (P1b road review A): a truck's payload and loading metres (H1), groupage limits on both
 * stackability branches (M1), the stack height and the trailer gauge (M2). Defaults from research R25
 * (DHL-NL trailer: 24,000 kg, 13.6 ldm, inside 13.60 × 2.45 × 2.60 m) and DHL-NO (stackable below 160 cm).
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
const outcome = (r: PricingResult) => (r.kind === "priced" ? ["priced", r.candidates[0]!.totals.quote.minor] : [r.reason, r.missing_fields ?? [], r.detail]);

describe("H1 — FTL is one truck: payload and loading metres", () => {
  const ftl = [load(roadTariff([ftlLine()]))];
  it("the defaults are R25's trailer: 24,000 kg and 13.6 ldm (2.4 m wide); a line may state its own", () => {
    const l = load(roadTariff([ftlLine()])).lines[0]!;
    expect([l.truck!.max_payload_kg, l.truck!.max_ldm, l.truck!.ldm_width_m].map(String)).toEqual(["24000", "13.6", "2.4"]);
    const own = load(roadTariff([ftlLine({ truck: { max_payload_kg: "25000", max_ldm: "13.6" } })])).lines[0]!;
    expect(String(own.truck!.max_payload_kg)).toBe("25000");
    expect(errs(roadTariff([ftlLine({ truck: { max_payload_kg: "0" } })]))).toMatch(/max_payload_kg must be > 0/);
    expect(errs(roadTariff([ltlLine({ truck: { max_payload_kg: "24000" } })]))).toMatch(/truck is only valid on FTL lines/);
  });
  it("60,000 kg → request_too_large: more than one truck", () => {
    expect(outcome(price(roadInput(statedKg("60000"), "FTL"), ftl, roadCtx()))).toEqual(["request_too_large", [], "the shipment (60000 kg) is more than one truck on every FTL rate (24000 kg / 13.6 ldm)"]);
  });
  it("66 non-stackable pallets (59,400 kg, 26.4 ldm) → request_too_large", () => {
    const r = price(roadInput(roadCargo([pallet(66, "120", "80", "100", "900", false)]), "FTL"), ftl, roadCtx());
    expect(outcome(r)).toEqual(["request_too_large", [], "the shipment (59400 kg, 26.4 loading metres) is more than one truck on every FTL rate (24000 kg / 13.6 ldm)"]);
  });
  it("34 non-stackable pallets of 100 kg fit the payload but not the floor (13.6 ldm = 34 × 0.4); 35 do not", () => {
    expect(outcome(price(roadInput(roadCargo([pallet(34, "120", "80", "100", "100", false)]), "FTL"), ftl, roadCtx()))[0]).toBe("priced");
    expect(outcome(price(roadInput(roadCargo([pallet(35, "120", "80", "100", "100", false)]), "FTL"), ftl, roadCtx()))[0]).toBe("request_too_large");
  });
  it("unknown stackability that decides whether it fits → ask stackable; fits either way → priced", () => {
    expect(outcome(price(roadInput(roadCargo([pallet(40, "120", "80", "100", "100", null)]), "FTL"), ftl, roadCtx()))).toEqual([
      "missing_required_field", ["stackable"], "whether the goods can be stacked decides whether they fit one truck (8 loading metres stacked, 16 not)",
    ]);
    expect(outcome(price(roadInput(roadCargo([pallet(20, "120", "80", "100", "100", null)]), "FTL"), ftl, roadCtx()))[0]).toBe("priced");
  });
  it("a stated weight alone is checked against the payload; no pieces → no floor check", () => {
    expect(outcome(price(roadInput(statedKg("24000"), "FTL"), ftl, roadCtx()))[0]).toBe("priced");
    expect(outcome(price(roadInput(statedKg("24001"), "FTL"), ftl, roadCtx()))[0]).toBe("request_too_large");
  });
});

describe("M1 — groupage limits are checked on both stackability branches", () => {
  it("CW is the same either way, but only the stacked load fits 6 ldm → ask stackable (was: request_too_large on the not-stacked figures)", () => {
    const line = ltlLine({ chargeable_weight: { kg_per_m3: "330", kg_per_ldm: "1000" }, groupage_limits: { max_cw_kg: "25000", max_ldm: "6" }, charges: [{ ...W6_FREIGHT, bands: [band("0", "1000", "12.00"), band("1001", "25000", "9.50")] }] });
    const r = price(roadInput(roadCargo([pallet(20, "120", "80", "100", "450", null)])), [load(roadTariff([line]))], roadCtx());
    expect(outcome(r)).toEqual(["missing_required_field", ["stackable"], "whether the goods can be stacked decides whether they fit the groupage limits (4 loading metres stacked, 8 not)"]);
  });
  it("over the limit stacked and not stacked → request_too_large, not a stackability question (L1)", () => {
    const r = price(roadInput(roadCargo([pallet(8, "120", "80", "100", "50", null)])), [load(roadTariff([ltlLine()]))], roadCtx());
    expect(outcome(r)).toEqual(["request_too_large", [], "the shipment (chargeable weight 3000 kg) is above the groupage limit of every LTL rate (2500 kg)"]);
  });
});

describe("M2 — the stack height and the trailer gauge", () => {
  const noStackRule = (over = {}) => ltlLine({ chargeable_weight: { kg_per_m3: "330", kg_per_ldm: "1850" }, ...over });
  it("by default (160 cm) a 180 cm pallet stated stackable is charged as not stackable — more loading metres, never fewer", () => {
    const t = [load(roadTariff([noStackRule()]))];
    const r = price(roadInput(roadCargo([pallet(2, "120", "80", "180", "400", true)])), t, roadCtx());
    expect(r.kind === "priced" && [String(r.candidates[0]!.legs[0]!.quantities.road!.ldm), String(r.candidates[0]!.legs[0]!.quantities.road!.chargeable_kg)]).toEqual(["0.8", "1480"]);
    const low = price(roadInput(roadCargo([pallet(2, "120", "80", "130", "400", true)])), t, roadCtx());
    expect(low.kind === "priced" && String(low.candidates[0]!.legs[0]!.quantities.road!.ldm)).toBe("0.4");
  });
  it("two-high must fit under the gauge height (260 cm, final review): 160 cm pallets stated stackable take 0.8 ldm; a line's own gauge decides", () => {
    const t = [load(roadTariff([noStackRule()]))];
    const ldm = (tariffs: typeof t, h: string) => {
      const r = price(roadInput(roadCargo([pallet(2, "120", "80", h, "400", true)])), tariffs, roadCtx());
      return r.kind === "priced" && String(r.candidates[0]!.legs[0]!.quantities.road!.ldm);
    };
    expect([ldm(t, "160"), ldm(t, "130"), ldm(t, "131")]).toEqual(["0.8", "0.4", "0.8"]);
    expect(ldm([load(roadTariff([noStackRule({ gauge: { max_piece_height_cm: "320" } })]))], "160")).toBe("0.4");
  });
  it("an FTL truck stacks under its gauge height too: 40 pallets of 150 cm fit only if stacked → never, so request_too_large", () => {
    const ftl = [load(roadTariff([ftlLine()]))];
    const r = price(roadInput(roadCargo([pallet(40, "120", "80", "150", "100", true)]), "FTL"), ftl, roadCtx());
    expect(outcome(r)[0]).toBe("request_too_large");
    expect(outcome(price(roadInput(roadCargo([pallet(40, "120", "80", "130", "100", true)]), "FTL"), ftl, roadCtx()))[0]).toBe("priced");
  });
  it("a tall piece with unknown stackability is not stacked either way, so it is never a question", () => {
    const r = price(roadInput(roadCargo([pallet(2, "120", "80", "180", "400", null)])), [load(roadTariff([noStackRule()]))], roadCtx());
    expect(r.kind === "priced" && r.candidates[0]!.legs[0]!.quantities.road!.stackability).toBe("UNKNOWN_SAME_BOTH_WAYS");
  });
  it("the gauge defaults to the trailer inside (1,360 × 245 × 260 cm); a piece over it → request_too_large", () => {
    const l = load(roadTariff([ltlLine()])).lines[0]!;
    expect([l.gauge!.max_piece_length_cm, l.gauge!.max_piece_width_cm, l.gauge!.max_piece_height_cm].map(String)).toEqual(["1360", "245", "260"]);
    const t = [load(roadTariff([ltlLine(), ftlLine()]))];
    expect(outcome(price(roadInput(roadCargo([pallet(1, "1500", "80", "100", "100", false)])), t, roadCtx()))).toEqual(["request_too_large", [], "a piece of 1500 × 80 × 100 cm is over the gauge of every LTL rate (1360 × 245 × 260 cm)"]);
    expect(outcome(price(roadInput(roadCargo([pallet(1, "120", "80", "400", "100", false)]), "FTL"), t, roadCtx()))[0]).toBe("request_too_large");
    expect(outcome(price(roadInput(roadCargo([pallet(1, "250", "245", "260", "100", false)]), "FTL"), t, roadCtx()))[0]).toBe("priced"); // on its edge
    expect(outcome(price(roadInput(roadCargo([pallet(1, "245", "300", "100", "100", false)]), "FTL"), t, roadCtx()))[0]).toBe("priced"); // turned on the floor
  });
  it("stack height and gauge are line data with positive values; gauge is road-only", () => {
    expect(errs(roadTariff([ltlLine({ chargeable_weight: { kg_per_m3: "330", stack_max_height_cm: "0" } })]))).toMatch(/stack_max_height_cm must be > 0/);
    expect(errs(roadTariff([ltlLine({ gauge: { max_piece_height_cm: "0" } })]))).toMatch(/max_piece_height_cm must be > 0/);
    const sea: TariffWire = { ...roadTariff([]), lines: [{ id: "S", offer_id: "O", mode: "LCL", carrier: "C", origin: { unlocode: "NLRTM" }, destination: { unlocode: "DEHAM" }, priority: 0, price_kind: "SELL", source_ref: "s", gauge: {}, charges: [{ id: "OF", code: "OF", description: "x", category: "FREIGHT", basis: "PER_WM", rate: "10", currency: "EUR" }] }] };
    expect(errs(sea)).toMatch(/gauge is only valid on road lines/);
  });
});
