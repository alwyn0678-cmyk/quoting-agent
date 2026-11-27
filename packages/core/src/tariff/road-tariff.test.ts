import { describe, it, expect } from "vitest";
import { loadTariff, type ChargeWire, type RateLineWire, type TariffWire } from "./model.js";
import { matchOffers } from "./matcher.js";
import { band, ftlLine, ltlLine, roadTariff, W6_FREIGHT } from "../pricing/road-fixtures.js";

/** Road tariffs (P1b road R4, design §4): zone ends, weight bands, the band floor, groupage limits, FTL lanes. */

const ok = (w: TariffWire) => {
  const r = loadTariff(w);
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.tariff;
};
const errs = (w: TariffWire) => {
  const r = loadTariff(w);
  return r.ok ? "" : r.errors.join("\n");
};
const freight = (over: Partial<ChargeWire>) => ({ ...W6_FREIGHT, ...over });
const ltl = (over: Partial<RateLineWire> = {}) => roadTariff([ltlLine(over)]);

describe("LTL lines load: zone ends, the CW rule as written, half-open bands, floor policy, limits", () => {
  it("a valid groupage line: integer source bands become half-open [from, to + 1), the top kept for the floor", () => {
    const l = ok(ltl()).lines[0]!;
    expect([l.mode, l.origin, l.destination]).toEqual(["LTL", { zone: "NL" }, { zone: "DE-2" }]);
    const frt = l.charges[0]!;
    expect(frt.bands.map((b) => [b.from_kg, b.below_kg, b.to_kg, b.basis, b.rate].map(String))).toEqual([
      ["0", "1001", "1000", "PER_100KG", "12"],
      ["1001", "2501", "2500", "PER_100KG", "9.5"],
    ]);
    expect(frt.band_policy).toBe("CARRIER_FLOOR");
    expect(frt.min?.minor).toBe(4500n);
    expect(l.road_cw && ["kg_per_m3" in l.road_cw.volume, String(l.road_cw.kg_per_ldm), String(l.road_cw.ldm_width_m)]).toEqual([true, "1850", "2.4"]);
    expect(l.road_cw!.rounding.map((s) => [s.up_to_kg, s.step_kg].map(String))).toEqual([["null", "100"]]);
    expect(String(l.groupage_limits!.max_cw_kg)).toBe("2500");
  });
  it("the last band may be open-ended; a per-shipment (job-rate) band has its own basis", () => {
    const bands = [band("0", "300", "60.00", "PER_SHIPMENT"), band("301", null, "18.00")];
    const l = ok(ltl({ charges: [freight({ bands })] })).lines[0]!;
    expect(l.charges[0]!.bands.map((b) => [b.basis, b.below_kg === null ? "open" : String(b.below_kg)])).toEqual([["PER_SHIPMENT", "301"], ["PER_100KG", "open"]]);
  });
  it("a gap or an overlap between bands fails the load, naming the weights", () => {
    expect(errs(ltl({ charges: [freight({ bands: [band("0", "1000", "12"), band("1002", "2500", "9.5")] })] }))).toMatch(/weight bands leave a gap between 1000 and 1002 kg/);
    expect(errs(ltl({ charges: [freight({ bands: [band("0", "1000", "12"), band("1000", "2500", "9.5")] })] }))).toMatch(/weight bands overlap at 1000 kg/);
  });
  it("bands start at 0, only the last may be open, bounds are whole kg, from ≤ to, and the bands cover the groupage limit", () => {
    expect(errs(ltl({ charges: [freight({ bands: [band("1", "2500", "9.5")] })] }))).toMatch(/first weight band must start at 0 kg/);
    expect(errs(ltl({ charges: [freight({ bands: [band("0", null, "12"), band("1001", "2500", "9.5")] })] }))).toMatch(/only the last weight band may be open/);
    expect(errs(ltl({ charges: [freight({ bands: [band("0", "1000.5", "12"), band("1001.5", "2500", "9.5")] })] }))).toMatch(/whole kg/);
    expect(errs(ltl({ charges: [freight({ bands: [band("0", "1000", "12"), band("1001", "900", "9.5")] })] }))).toMatch(/ends before it starts/);
    expect(errs(ltl({ groupage_limits: { max_cw_kg: "4000" } }))).toMatch(/weight bands end at 2500 kg, below the groupage limit of 4000 kg/);
  });
  it("a banded charge is the line's one FREIGHT charge, has no rate of its own and no max; only LTL lines have bands", () => {
    expect(errs(ltl({ charges: [freight({ category: "SURCHARGE" })] }))).toMatch(/WEIGHT_BAND.*FREIGHT/);
    expect(errs(ltl({ charges: [freight({ rate: "12" })] }))).toMatch(/must not set rate/);
    expect(errs(ltl({ charges: [freight({ max: "500" })] }))).toMatch(/must not set max/);
    expect(errs(ltl({ charges: [freight({}), freight({ id: "FRT2" })] }))).toMatch(/exactly one WEIGHT_BAND freight charge/);
    expect(errs(ltl({ charges: [{ id: "FEE", code: "FEE", description: "Fee", category: "LOCAL", basis: "PER_SHIPMENT", rate: "10", currency: "EUR" }] }))).toMatch(/exactly one WEIGHT_BAND freight charge/);
    expect(errs(roadTariff([ftlLine({ charges: [freight({})] })]))).toMatch(/WEIGHT_BAND is not valid for FTL/);
    expect(errs(ltl({ charges: [freight({ basis: "PER_SHIPMENT", bands: undefined, rate: "1" })] }))).toMatch(/exactly one WEIGHT_BAND/);
  });
  it("the CW rule states exactly one volume factor; weight steps ascend to an open last step, in whole kg", () => {
    expect(errs(ltl({ chargeable_weight: { kg_per_ldm: "1850" } }))).toMatch(/exactly one of kg_per_m3 and dm3_per_kg/);
    expect(errs(ltl({ chargeable_weight: { kg_per_m3: "330", dm3_per_kg: "3" } }))).toMatch(/exactly one of kg_per_m3 and dm3_per_kg/);
    expect(errs(ltl({ chargeable_weight: { dm3_per_kg: "0" } }))).toMatch(/must be > 0/);
    expect(errs(ltl({ chargeable_weight: { kg_per_m3: "330", rounding: [{ up_to_kg: "1000", step_kg: "10" }] } }))).toMatch(/last weight step must have no up_to_kg/);
    expect(errs(ltl({ chargeable_weight: { kg_per_m3: "330", rounding: [{ up_to_kg: "1000", step_kg: "10" }, { up_to_kg: "500", step_kg: "50" }, { step_kg: "100" }] } }))).toMatch(/ascending/);
    expect(errs(ltl({ chargeable_weight: { kg_per_m3: "330", rounding: [{ step_kg: "0.5" }] } }))).toMatch(/whole kg/);
    expect(errs(ltl({ chargeable_weight: undefined }))).toMatch(/LTL line 'G-NL-DE2' needs chargeable_weight and groupage_limits/);
    expect(errs(ltl({ groupage_limits: undefined }))).toMatch(/needs chargeable_weight and groupage_limits/);
  });
  it("road lines need zone ends that exist; zone ends are road-only; container, W/M, B/L and per-kg bases are refused", () => {
    expect(errs(ltl({ destination: { zone: "DE-9" } }))).toMatch(/unknown zone 'DE-9'/);
    expect(errs(ltl({ origin: { country: "NL" } }))).toMatch(/LTL line 'G-NL-DE2' needs zone ends/);
    expect(errs(roadTariff([{ ...ltlLine(), id: "S1", mode: "LCL", chargeable_weight: undefined, groupage_limits: undefined, charges: [{ id: "OF", code: "OF", description: "x", category: "FREIGHT", basis: "PER_WM", rate: "10", currency: "EUR" }] }]))).toMatch(/zone ends are only valid on road lines/);
    for (const basis of ["PER_CONTAINER", "PER_WM", "PER_BL", "PER_KG_CHARGEABLE"] as const) {
      expect(errs(ltl({ charges: [W6_FREIGHT, { id: "X", code: "X", description: "x", category: "SURCHARGE", basis, rate: "1", currency: "EUR" }] }))).toMatch(new RegExp(`${basis} is not valid for LTL`));
    }
    expect(errs(roadTariff([ltlLine()], { zone_tables: { T: [{ id: "A", country: "DE", prefix_len: 2, prefixes: ["60"] }, { id: "B", country: "DE", prefix_len: 2, prefixes: ["60"] }] } }))).toMatch(/overlap/);
  });
});

describe("FTL lines: a zone → zone flat rate per truck", () => {
  it("loads with a PER_TRUCK freight charge and no CW rule; PER_TRUCK is FTL-only; FTL takes no CW rule or limits", () => {
    const l = ok(roadTariff([ftlLine()])).lines[0]!;
    expect([l.mode, l.charges[0]!.basis, l.road_cw, l.groupage_limits]).toEqual(["FTL", "PER_TRUCK", null, null]);
    expect(errs(ltl({ charges: [W6_FREIGHT, { id: "TRK", code: "TRK", description: "x", category: "FREIGHT", basis: "PER_TRUCK", rate: "1", currency: "EUR" }] }))).toMatch(/PER_TRUCK is not valid for LTL/);
    expect(errs(roadTariff([ftlLine({ chargeable_weight: { kg_per_m3: "330" } })]))).toMatch(/FTL line 'F-NL-DE2' must not set chargeable_weight or groupage_limits/);
  });
});

describe("road content hash: semantic, and existing sea/air hashes untouched", () => {
  it("explicit defaults (2.4 m, whole-kg step, CARRIER_FLOOR) and decimal spelling do not move it; values and zones do", () => {
    const h = ok(roadTariff([ltlLine({ chargeable_weight: { kg_per_m3: "330", kg_per_ldm: "1850" } })])).content_hash;
    expect(ok(roadTariff([ltlLine({ chargeable_weight: { kg_per_m3: "330.0", kg_per_ldm: "1850", ldm_width_m: "2.40", rounding: [{ step_kg: "1" }] } })])).content_hash).toBe(h);
    expect(ok(roadTariff([ltlLine({ chargeable_weight: { kg_per_m3: "330", kg_per_ldm: "1850" }, charges: [freight({ band_policy: "CARRIER_FLOOR" })] })])).content_hash).toBe(h);
    expect(ok(roadTariff([ltlLine({ chargeable_weight: { kg_per_m3: "333", kg_per_ldm: "1850" } })])).content_hash).not.toBe(h);
    const reordered = { "DE-DEST": [...roadTariff([]).zone_tables!["DE-DEST"]!].reverse(), "NL-ORIGIN": roadTariff([]).zone_tables!["NL-ORIGIN"]! };
    expect(ok(roadTariff([ltlLine({ chargeable_weight: { kg_per_m3: "330", kg_per_ldm: "1850" } })], { zone_tables: reordered })).content_hash).toBe(h);
  });
});

describe("road matching: a line's zone ends match a door key", () => {
  const t = ok(roadTariff([ltlLine(), ftlLine()]));
  const q = (origin: string, destination: string, mode: "LTL" | "FTL" = "LTL") => matchOffers([t], { mode, origin, destination, equipment: [], as_of: "2026-11-27", pricing_date: "2026-11-27" });
  it("NL-5928 → DE-60311 matches the NL → DE-2 groupage line; FTL matches its own lane line", () => {
    const r = q("NL-5928", "DE-60311");
    expect(r.kind === "matched" && r.offers.map((o) => o.lines[0]!.line.id)).toEqual(["G-NL-DE2"]);
    const f = q("NL-5928", "DE-60311", "FTL");
    expect(f.kind === "matched" && f.offers.map((o) => o.lines[0]!.line.id)).toEqual(["F-NL-DE2"]);
  });
  it("a door in no line zone (DE-01067 is zone DE-4, not priced) → out_of_scope_lane", () => {
    expect(q("NL-5928", "DE-01067")).toMatchObject({ kind: "none", reason: "out_of_scope_lane" });
    expect(q("NL-5928", "DE-99999")).toMatchObject({ kind: "none", reason: "out_of_scope_lane" });
  });
});
