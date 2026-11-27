import { describe, it, expect } from "vitest";
import { Dec } from "../money/dec.js";
import { money } from "../money/money.js";
import { normalizeCargo } from "../request/normalize.js";
import { loadTariff, type TariffWire } from "../tariff/model.js";
import { price, type PriceInput, type PricingContext } from "../pricing/engine.js";
import type { ChargeLine, PricingResult, RouteOption } from "../pricing/types.js";
import type { MarginRule } from "../margin/margin.js";
import { checkInvariants, guardPricing } from "./guard.js";
import {
  band, fuelCharge, fuelIndex, ftlLine, ltlLine, MAUT, pallet, roadCargo, roadCtx, roadInput, roadTariff, statedKg, W1_CARGO, W6_FREIGHT, W7_TABLE,
} from "../pricing/road-fixtures.js";

/**
 * The guard recomputes every road line on its own from the tariff and the request (P1b road R6):
 * chargeable weight (both stackability branches when one is unknown), band and floor, the floater's
 * row or steps, the zone toll — and flags any tampered figure as line_recompute.
 */

const load = (w: TariffWire) => {
  const r = loadTariff(w);
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.tariff;
};
/** Deep copy that keeps Dec values as Dec (structuredClone would make them plain objects). */
const clone = <T,>(v: T): T => {
  if (v === null || typeof v !== "object" || v instanceof Dec) return v;
  if (Array.isArray(v)) return v.map(clone) as T;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)])) as T;
};
const lineOf = (o: RouteOption, id: string): ChargeLine => o.legs[0]!.lines.find((l) => l.receipt.charge_id === id)!;

function setup(input: PriceInput, wire: TariffWire, ctx: PricingContext) {
  const tariffs = [load(wire)];
  const r = price(input, tariffs, ctx);
  if (r.kind !== "priced") throw new Error(`expected priced, got ${r.reason}: ${r.detail}`);
  /** Tamper with a copy of the first option (keeping its subtotal and total consistent when asked). */
  const mutate = (f: (o: RouteOption) => void, keepSums = false) => {
    const copy = clone(r) as Extract<PricingResult, { kind: "priced" }>;
    const o = copy.candidates[0]!;
    const before = o.legs[0]!.lines.reduce((acc, l) => acc + l.sell.minor, 0n);
    f(o);
    if (keepSums) {
      const delta = o.legs[0]!.lines.reduce((acc, l) => acc + l.sell.minor, 0n) - before;
      o.totals.by_currency = [money(o.totals.by_currency[0]!.minor + delta, "EUR")];
      o.totals.quote = money(o.totals.quote.minor + delta, "EUR");
    }
    return checkInvariants(input, tariffs, ctx, copy);
  };
  return { tariffs, r, mutate };
}

// W18: groupage NL 5928 → DE 60311, W1 cargo: freight 142.50 + fuel 21.38 + DE Maut 6.30 = 170.18.
const W18_CTX = roadCtx({ fuel_indices: [fuelIndex()] });
const W18 = () => setup(roadInput(W1_CARGO), roadTariff([ltlLine({ charges: [W6_FREIGHT, fuelCharge(W7_TABLE("groupage")), MAUT] })]), W18_CTX);

describe("a clean road quote passes the guard", () => {
  it("W18 end to end → []", () => {
    const { tariffs, r } = W18();
    expect(guardPricing(roadInput(W1_CARGO), tariffs, W18_CTX, r)).toEqual([]);
  });
  it.each(["300", "870", "1150", "1290"])("W6 at %s kg (minimum, band, floor, band) → []", (kg) => {
    const input = roadInput(statedKg(kg));
    const { tariffs, r } = setup(input, roadTariff([ltlLine()]), roadCtx());
    expect(guardPricing(input, tariffs, roadCtx(), r)).toEqual([]);
  });
  it("a chained floor (review A L2): 2,001 kg on a steep first band stays at band A's 200.00 → []", () => {
    const input = roadInput(statedKg("2001"));
    const steep = roadTariff([ltlLine({ chargeable_weight: { kg_per_m3: "330" }, charges: [{ ...W6_FREIGHT, min: undefined, bands: [band("0", "1000", "20.00"), band("1001", "2000", "9.00"), band("2001", "2500", "8.00")] }] })]);
    const { tariffs, r, mutate } = setup(input, steep, roadCtx());
    expect(guardPricing(input, tariffs, roadCtx(), r)).toEqual([]);
    expect(mutate((o) => { const l = lineOf(o, "FRT"); l.sell = money(18000n, "EUR"); }, true)).toEqual(["line_recompute"]); // the unchained floor
  });
  it("a fuel index in a gap closed by between_rows: UPPER → []; the receipt naming LOWER → line_recompute", () => {
    const gapped = { kind: "TABLE", resolution: "0.01", between_rows: "UPPER", rows: [{ from: "100.00", to: "192.14", pct: "9.0" }, { from: "192.16", to: "214.50", pct: "15.0" }] };
    const ctx = roadCtx({ fuel_indices: [fuelIndex("192.15")] });
    const { tariffs, r, mutate } = setup(roadInput(W1_CARGO), roadTariff([ltlLine({ charges: [W6_FREIGHT, fuelCharge(gapped)] })]), ctx);
    expect(guardPricing(roadInput(W1_CARGO), tariffs, ctx, r)).toEqual([]);
    expect(mutate((o) => { lineOf(o, "FSC").receipt.road!.fuel!.between_rows = "LOWER"; })).toEqual(["line_recompute"]);
  });
  it("an FTL lane with a direct floater, a W8 step floater and a W15 zone toll → []", () => {
    const ftl = roadInput(statedKg("500"), "FTL");
    const t1 = setup(ftl, roadTariff([ftlLine({ charges: [...ftlLine().charges, fuelCharge(W7_TABLE("direct"))] })]), W18_CTX);
    expect(guardPricing(ftl, t1.tariffs, W18_CTX, t1.r)).toEqual([]);
    const step = { kind: "STEP", base_index: "92.00", increment_pct: "4", start_pct: "4.0", step_pct: "0.5", boundary: "INCLUSIVE" };
    const ctx8 = roadCtx({ fuel_indices: [fuelIndex("183.31")] });
    const t2 = setup(roadInput(W1_CARGO), roadTariff([ltlLine({ charges: [W6_FREIGHT, fuelCharge(step)] })]), ctx8);
    expect(guardPricing(roadInput(W1_CARGO), t2.tariffs, ctx8, t2.r)).toEqual([]);
    const de4 = roadInput(statedKg("800"), "LTL", "NL-5928", "DE-01067");
    const t3 = setup(de4, roadTariff([ltlLine({ destination: { zone: "DE-4" }, charges: [W6_FREIGHT, MAUT] })]), roadCtx());
    expect(guardPricing(de4, t3.tariffs, roadCtx(), t3.r)).toEqual([]);
  });
  it("unknown but irrelevant stackability, a job-rate band and a BUY line under a margin rule → []", () => {
    const heavy = roadInput(roadCargo([pallet(2, "120", "80", "100", "900", null)]));
    const t1 = setup(heavy, roadTariff([ltlLine()]), roadCtx());
    expect(guardPricing(heavy, t1.tariffs, roadCtx(), t1.r)).toEqual([]);
    const job = roadInput(statedKg("350"));
    const t2 = setup(job, roadTariff([ltlLine({ charges: [{ ...W6_FREIGHT, min: undefined, bands: [band("0", "300", "60.00", "PER_SHIPMENT"), band("301", "2500", "12.00")] }] })]), roadCtx());
    expect(guardPricing(job, t2.tariffs, roadCtx(), t2.r)).toEqual([]);
    const rule: MarginRule = { id: "M-LTL", match: { mode: "LTL" }, kind: "MARKUP_ON_BUY", value: Dec.parse("0.10"), applies_to: "ALL", priority: 0 };
    const ctx = roadCtx({ fuel_indices: [fuelIndex()], margin_rules: [rule] });
    const t3 = setup(roadInput(W1_CARGO), roadTariff([ltlLine({ price_kind: "BUY", charges: [W6_FREIGHT, fuelCharge(W7_TABLE("groupage")), MAUT] })]), ctx);
    expect(guardPricing(roadInput(W1_CARGO), t3.tariffs, ctx, t3.r)).toEqual([]);
  });
});

describe("P1b road final review — the guard checks the diesel line on the sell freight", () => {
  const rule: MarginRule = { id: "M-LTL", match: { mode: "LTL" }, kind: "MARKUP_ON_BUY", value: Dec.parse("0.18"), applies_to: ["FREIGHT"], priority: 0 };
  const ctx = roadCtx({ fuel_indices: [fuelIndex()], margin_rules: [rule] });
  const buy = () => setup(roadInput(W1_CARGO), roadTariff([ltlLine({ price_kind: "BUY", charges: [W6_FREIGHT, fuelCharge(W7_TABLE("groupage")), MAUT] })]), ctx);
  it("15.0 % of the sell freight 168.15 = 25.22 → []", () => {
    const { tariffs, r } = buy();
    expect(guardPricing(roadInput(W1_CARGO), tariffs, ctx, r)).toEqual([]);
  });
  it("the diesel sold at its buy (21.38) or marked up on its own (25.23), sums kept → line_recompute", () => {
    const { mutate } = buy();
    expect(mutate((o) => { lineOf(o, "FSC").sell = money(2138n, "EUR"); }, true)).toEqual(["line_recompute"]);
    expect(mutate((o) => { lineOf(o, "FSC").sell = money(2523n, "EUR"); }, true)).toEqual(["line_recompute"]);
  });
  it("a receipt stating another sell base → line_recompute", () => {
    const { mutate } = buy();
    expect(mutate((o) => { lineOf(o, "FSC").receipt.road!.fuel!.sell_base = money(14250n, "EUR"); })).toEqual(["line_recompute"]);
  });
});

describe("tampered road lines → line_recompute", () => {
  it("the band: another band's rate, or a receipt naming another band", () => {
    const { mutate } = W18();
    expect(mutate((o) => { lineOf(o, "FRT").rate = Dec.parse("12"); })).toContain("line_recompute");
    expect(mutate((o) => { lineOf(o, "FRT").receipt.road!.band!.from_kg = Dec.parse("0"); })).toEqual(["line_recompute"]);
    expect(mutate((o) => { lineOf(o, "FRT").receipt.road!.band!.to_kg = Dec.parse("1000"); })).toEqual(["line_recompute"]);
  });
  it("the floor: W6 at 1,150 kg sold at the band's 114.00 instead of the 120.00 floor, sums kept consistent", () => {
    const input = roadInput(statedKg("1150"));
    const { mutate } = setup(input, roadTariff([ltlLine()]), roadCtx());
    expect(mutate((o) => { const l = lineOf(o, "FRT"); l.sell = money(11400n, "EUR"); l.clamped = null; l.receipt.road!.band!.floor_applied = false; }, true)).toEqual(["line_recompute"]);
    expect(mutate((o) => { lineOf(o, "FRT").receipt.road!.band!.floor_applied = false; })).toEqual(["line_recompute"]);
  });
  it("the fuel %: a 16 % rate, a receipt naming another row, pct or index value, a forged base", () => {
    const { mutate } = W18();
    expect(mutate((o) => { const l = lineOf(o, "FSC"); l.rate = Dec.parse("0.16"); l.sell = money(2280n, "EUR"); }, true)).toEqual(["line_recompute"]);
    expect(mutate((o) => { lineOf(o, "FSC").receipt.road!.fuel!.pct = Dec.parse("16"); })).toEqual(["line_recompute"]);
    expect(mutate((o) => { lineOf(o, "FSC").receipt.road!.fuel!.row = { from: Dec.parse("214.51"), to: Dec.parse("220") }; })).toEqual(["line_recompute"]);
    expect(mutate((o) => { lineOf(o, "FSC").receipt.road!.fuel!.index_value = Dec.parse("213"); })).toEqual(["line_recompute"]);
    expect(mutate((o) => { const l = lineOf(o, "FSC"); l.qty = Dec.parse("148.8"); l.sell = money(2232n, "EUR"); }, true)).toEqual(["line_recompute"]);
  });
  it("the toll: another zone's rate, or a receipt naming another zone", () => {
    const { mutate } = W18();
    expect(mutate((o) => { const l = lineOf(o, "MAUT"); l.rate = Dec.parse("0.75"); l.sell = money(1125n, "EUR"); }, true)).toEqual(["line_recompute"]);
    expect(mutate((o) => { lineOf(o, "MAUT").receipt.road!.toll = { zone_table: "DE-MAUT", zone: "MAUT-4" }; })).toEqual(["line_recompute"]);
  });
  it("the chargeable weight: in the leg's quantities, in a line's receipt, or a line's quantity", () => {
    const { mutate } = W18();
    expect(mutate((o) => { const leg = o.legs[0]!; leg.quantities = { ...leg.quantities, road: { ...leg.quantities.road!, chargeable_kg: Dec.parse("1400") } }; })).toEqual(["line_recompute"]);
    expect(mutate((o) => { lineOf(o, "MAUT").receipt.road!.cw!.ldm_kg = Dec.parse("740"); })).toEqual(["line_recompute"]);
    expect(mutate((o) => { const l = lineOf(o, "FRT"); l.qty = Dec.parse("14"); l.sell = money(13300n, "EUR"); }, true)).toEqual(["line_recompute"]);
  });
  it("both stackability branches: a quote priced on the not-stacked weight for a request whose stackability is unknown and decisive → line_recompute", () => {
    const stated = roadInput(W1_CARGO);
    const { tariffs, r } = setup(stated, roadTariff([ltlLine()]), roadCtx());
    const unknown: PriceInput = { ...stated, cargo: normalizeCargo(roadCargo([pallet(2, "120", "80", "180", "400", null)])) };
    expect(checkInvariants(unknown, tariffs, roadCtx(), r)).toContain("line_recompute");
  });
});

describe("the guard checks what the line may carry and where, on its own (review A M5)", () => {
  it("a 2,400 kg quote against its rate line's groupage limit mutated to 1,000 kg → over_capacity", () => {
    const input = roadInput(statedKg("2400"));
    const { tariffs, r } = setup(input, roadTariff([ltlLine()]), roadCtx());
    const narrowed = tariffs.map((t) => ({ ...t, lines: t.lines.map((l) => ({ ...l, groupage_limits: { max_cw_kg: Dec.parse("1000"), max_ldm: null } })) }));
    expect(checkInvariants(input, narrowed, roadCtx(), r)).toContain("over_capacity");
  });
  it("a DE-2 rate line on a DE-01067 address (zone DE-4) → lane_mismatch", () => {
    const input = roadInput(statedKg("800"));
    const { tariffs, r } = setup(input, roadTariff([ltlLine()]), roadCtx());
    expect(checkInvariants({ ...input, destination: "DE-01067" }, tariffs, roadCtx(), r)).toContain("lane_mismatch");
    expect(checkInvariants({ ...input, origin: "BE-1000" }, tariffs, roadCtx(), r)).toContain("lane_mismatch");
  });
  it("an FTL quote against a truck mutated to 10,000 kg, and a piece over a mutated gauge → over_capacity", () => {
    const input = roadInput(roadCargo([pallet(20, "120", "80", "100", "1000", false)]), "FTL");
    const { tariffs, r } = setup(input, roadTariff([ftlLine()]), roadCtx());
    expect(checkInvariants(input, tariffs, roadCtx(), r)).toEqual([]);
    const light = tariffs.map((t) => ({ ...t, lines: t.lines.map((l) => ({ ...l, truck: { ...l.truck!, max_payload_kg: Dec.parse("10000") } })) }));
    expect(checkInvariants(input, light, roadCtx(), r)).toContain("over_capacity");
    const short = tariffs.map((t) => ({ ...t, lines: t.lines.map((l) => ({ ...l, gauge: { ...l.gauge!, max_piece_height_cm: Dec.parse("90") } })) }));
    expect(checkInvariants(input, short, roadCtx(), r)).toContain("over_capacity");
  });
  it("its chargeable weight is its own: a rate line's stack height and headroom mutated so W1's pallets may stack → line_recompute", () => {
    const { tariffs, r } = setup(roadInput(roadCargo([pallet(2, "120", "80", "180", "400", true)])), roadTariff([ltlLine({ chargeable_weight: { kg_per_m3: "330", kg_per_ldm: "1850" } })]), roadCtx());
    const input = roadInput(roadCargo([pallet(2, "120", "80", "180", "400", true)]));
    expect(checkInvariants(input, tariffs, roadCtx(), r)).toEqual([]);
    const tall = tariffs.map((t) => ({ ...t, lines: t.lines.map((l) => ({ ...l, road_cw: { ...l.road_cw!, stack_max_height_cm: Dec.parse("200"), stack_headroom_cm: Dec.parse("400") } })) }));
    expect(checkInvariants(input, tall, roadCtx(), r)).toContain("line_recompute");
  });
  it("its two-high stack fits under the trailer height (final review): three 150 cm crates take three places; a mutated headroom → line_recompute", () => {
    const crates = roadInput(roadCargo([pallet(3, "120", "80", "150", "85", true)]));
    const { tariffs, r } = setup(crates, roadTariff([ltlLine({ chargeable_weight: { kg_per_m3: "330", kg_per_ldm: "1850" } })]), roadCtx());
    expect(r.kind === "priced" && String(r.candidates[0]!.legs[0]!.quantities.road!.ldm)).toBe("1.2");
    expect(checkInvariants(crates, tariffs, roadCtx(), r)).toEqual([]);
    const roomy = tariffs.map((t) => ({ ...t, lines: t.lines.map((l) => ({ ...l, road_cw: { ...l.road_cw!, stack_headroom_cm: Dec.parse("300") } })) }));
    expect(checkInvariants(crates, roomy, roadCtx(), r)).toContain("line_recompute");
  });
});
