import { describe, it, expect } from "vitest";
import { Dec } from "../money/dec.js";
import { money } from "../money/money.js";
import { convert, type FxSnapshot } from "../money/fx.js";
import { loadTariff, type ChargeCategory, type TariffWire, type RateLineWire, type ChargeWire } from "../tariff/model.js";
import { normalizeCargo } from "../request/normalize.js";
import type { Cargo } from "../request/schema.js";
import { price, type PricingContext, type PriceInput } from "./engine.js";
import { toWire } from "./wire.js";
import type { MarginRule } from "../margin/margin.js";
import { guardPricing } from "../guard/guard.js";

const c = (over: Partial<ChargeWire>): ChargeWire => ({
  id: "OF", code: "OF", description: "Ocean freight", category: "FREIGHT", basis: "PER_CONTAINER", rate: "0", currency: "USD", ...over,
});
const fclLine = (id: string, equipment: string, of: string, baf: string, over: Partial<RateLineWire> = {}): RateLineWire => ({
  id, offer_id: "O1", mode: "FCL", carrier: "Northwind Lines", origin: { unlocode: "CNSHA" }, destination: { unlocode: "NLRTM" },
  equipment, priority: 0, price_kind: "BUY", transit_days: 32, source_ref: `nw-fcl.xlsx!${id}`,
  charges: [
    c({ rate: of }),
    c({ id: "BAF", code: "BAF", description: "Bunker adjustment", category: "SURCHARGE", rate: baf }),
    c({ id: "DOC", code: "DOC", description: "Documentation", category: "DOCUMENT", basis: "PER_BL", rate: "50" }),
  ],
  ...over,
});
const lclLine: RateLineWire = {
  id: "LCL1", offer_id: "L1", mode: "LCL", carrier: "Aurora Consol", origin: { unlocode: "CNSHA" }, destination: { unlocode: "NLRTM" },
  priority: 0, price_kind: "BUY", transit_days: 38, source_ref: "aurora-lcl.xlsx!R3",
  charges: [
    c({ id: "OF", basis: "PER_WM", rate: "85", min: "85" }),
    c({ id: "CFS", code: "CFS", description: "CFS handling", category: "LOCAL", basis: "PER_WM", rate: "25" }),
    c({ id: "DOC", code: "DOC", description: "Documentation", category: "DOCUMENT", basis: "PER_BL", rate: "45" }),
  ],
};
const tariff = (lines: RateLineWire[]): TariffWire => ({
  id: "T1", tenant_id: "linkport", version: "2026-10-v1", source: { kind: "mock-world", ref: "t1.json" },
  valid_from: "2026-10-01", valid_to: "2026-12-31", port_groups: {}, lines,
});
const load = (w: TariffWire) => {
  const r = loadTariff(w);
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.tariff;
};
const fx: FxSnapshot = { base: "EUR", rates: { EUR: Dec.ONE, USD: Dec.parse("1.1234") }, source: "ECB", as_of: "2026-10-21" };
const markupFreight: MarginRule = { id: "M-FCL", match: { mode: "FCL" }, kind: "MARKUP_ON_BUY", value: Dec.parse("0.10"), applies_to: ["FREIGHT"], priority: 0 };
const grossAll = (min?: string): MarginRule => ({
  id: "M-LCL", match: { mode: "LCL" }, kind: "GROSS_MARGIN", value: Dec.parse("0.15"), applies_to: "ALL", priority: 0,
  ...(min ? { min_margin: money(BigInt(Math.round(Number(min) * 100)), "EUR") } : {}),
});
const ctx = (rules: MarginRule[], over: Partial<PricingContext> = {}): PricingContext => ({
  as_of: "2026-10-21", quote_currency: "EUR", max_options: 3, quote_validity_days: 14, fx, margin_rules: rules, port_groups: {}, ...over,
});
const cargo = (over: Partial<Cargo>): Cargo => ({
  containers: [], pieces: [], stated_total_weight: null, stated_total_volume: null, commodity: null,
  dangerous_goods: null, temperature_controlled: null, ...over,
});
const input = (mode: "FCL" | "LCL", cg: Cargo, ready: string | null = null): PriceInput => ({
  mode, origin: "CNSHA", destination: "NLRTM", cargo: normalizeCargo(cg), ready_date: ready,
});

describe("pricing engine — mixed FCL with margin and FX (hand-verified)", () => {
  const t = load(tariff([fclLine("N45", "45G1", "2950", "400"), fclLine("N20", "22G1", "2100", "200")]));
  const req = input("FCL", cargo({ containers: [{ type_raw: "40HC", qty: 2 }, { type_raw: "20GP", qty: 1 }] }));
  const r = price(req, [t], ctx([markupFreight]));
  it("prices one option combining both equipment lines of the same offer", () => {
    expect(r.kind).toBe("priced");
    if (r.kind !== "priced") return;
    expect(r.candidates).toHaveLength(1);
    const o = r.candidates[0]!;
    expect(o.legs[0]!.lines.map((l) => `${l.code}:${l.equipment ?? "-"}:${l.buy?.minor}:${l.sell.minor}`)).toEqual([
      "OF:22G1:210000:231000", "BAF:22G1:20000:20000",
      "OF:45G1:590000:649000", "BAF:45G1:80000:80000",
      "DOC:-:5000:5000",
    ]);
    expect(o.totals.by_currency).toEqual([money(985000n, "USD")]);
    expect(o.totals.quote).toEqual(money(876803n, "EUR")); // USD 9,850.00 → EUR 8,768.03
    expect(o.fx_conversions.map((x) => `${x.kind}:${x.from}->${x.to}:${x.input_minor}->${x.output_minor}`)).toEqual(["SELL:USD->EUR:985000->876803"]);
    expect(o.transit_days).toBe(32);
    expect(o.valid_until).toBe("2026-11-04"); // as-of + 14 days < tariff end
  });
  it("every line carries a reproducible receipt", () => {
    if (r.kind !== "priced") throw new Error("not priced");
    const of = r.candidates[0]!.legs[0]!.lines.find((l) => l.code === "OF" && l.equipment === "45G1")!;
    expect(of.receipt).toMatchObject({ tariff_id: "T1", tariff_version: "2026-10-v1", rate_line_id: "N45", charge_id: "OF", source_ref: "nw-fcl.xlsx!N45", margin_rule_id: "M-FCL", rounding: "HALF_AWAY_FROM_ZERO" });
    expect(of.receipt.content_hash).toBe(t.content_hash);
    expect(of.qty.toString()).toBe("2");
    expect(of.rate.toString()).toBe("2950");
  });
  it("is deterministic: the canonical wire form is byte-identical across runs", () => {
    const again = price(req, [t], ctx([markupFreight]));
    expect(JSON.stringify(toWire(again))).toBe(JSON.stringify(toWire(r)));
  });
});

describe("pricing engine — the company settings version on the trace (P3a-1 review: invariants 2/8)", () => {
  const t = load(tariff([fclLine("N45", "45G1", "2950", "400")]));
  const req = input("FCL", cargo({ containers: [{ type_raw: "40HC", qty: 1 }] }));
  it("a context built from company settings records their version on the trace, priced or not", () => {
    const priced = price(req, [t], ctx([markupFreight], { settings_version: 7 }));
    expect(priced.trace.settings_version).toBe(7);
    const refused = price(req, [t], ctx([], { settings_version: 7 })); // BUY without a margin rule
    expect([refused.kind, refused.trace.settings_version]).toEqual(["unpriceable", 7]);
    expect(JSON.stringify(toWire(priced))).toContain('"settings_version":7');
  });
  it("an offline context (no settings) leaves the trace exactly as before: no key at all", () => {
    const r = price(req, [t], ctx([markupFreight]));
    expect("settings_version" in r.trace).toBe(false);
    expect(JSON.stringify(toWire(r))).not.toContain("settings_version");
  });
});

describe("pricing engine — LCL W/M, gross margin, minimum margin, minimum charge", () => {
  const t = load(tariff([lclLine]));
  const threePallets = cargo({ pieces: [{ qty: 3, length: { value: "120", unit: "cm" }, width: { value: "80", unit: "cm" }, height: { value: "150", unit: "cm" }, weight_each: { value: "400", unit: "kg" }, stackable: false }] });
  it("revenue tons = max(1.2 t, 4.32 m³); gross margin 15% per line", () => {
    const r = price(input("LCL", threePallets), [t], ctx([grossAll()]));
    if (r.kind !== "priced") throw new Error(JSON.stringify(r));
    const o = r.candidates[0]!;
    expect(o.legs[0]!.lines.map((l) => `${l.code}:${l.qty.toString()}:${l.buy?.minor}:${l.sell.minor}`)).toEqual([
      "OF:4.32:36720:43200", "CFS:4.32:10800:12706", "DOC:1:4500:5294",
    ]);
    expect(o.totals.quote).toEqual(money(54477n, "EUR")); // USD 612.00 → EUR 544.77
  });
  it("a minimum-margin shortfall becomes one separate MARGIN_ADJ line in the quote currency", () => {
    const r = price(input("LCL", threePallets), [t], ctx([grossAll("100")]));
    if (r.kind !== "priced") throw new Error(JSON.stringify(r));
    const o = r.candidates[0]!;
    const adj = o.adjustments.find((l) => l.code === "MARGIN_ADJ")!;
    expect(adj.sell).toEqual(money(1829n, "EUR")); // margin EUR 81.71 → top up 18.29
    expect(adj.buy).toBeNull();
    expect(o.totals.quote).toEqual(money(56306n, "EUR"));
    expect(o.fx_conversions.map((x) => x.kind).sort()).toEqual(["BUY", "SELL"]);
  });
  it("applies the carrier minimum charge (0.125 RT × 85 = 10.63 → min 85.00)", () => {
    const tiny = cargo({ pieces: [{ qty: 1, length: { value: "50", unit: "cm" }, width: { value: "50", unit: "cm" }, height: { value: "50", unit: "cm" }, weight_each: { value: "20", unit: "kg" }, stackable: true }] });
    const r = price(input("LCL", tiny), [t], ctx([grossAll()]));
    if (r.kind !== "priced") throw new Error(JSON.stringify(r));
    const of = r.candidates[0]!.legs[0]!.lines.find((l) => l.code === "OF")!;
    expect(of.buy).toEqual(money(8500n, "USD"));
    expect(of.clamped).toBe("min");
  });
});

describe("pricing engine — fail closed, never guess", () => {
  const t = load(tariff([fclLine("N45", "45G1", "2950", "400")]));
  const req = input("FCL", cargo({ containers: [{ type_raw: "40HC", qty: 1 }] }));
  it("a BUY offer without any applicable margin rule is a configuration error (never sold at cost)", () => {
    const r = price(req, [t], ctx([]));
    expect(r.kind === "unpriceable" && r.reason).toBe("tariff_config_error");
  });
  it("needed FX but stale snapshot → fx_invalid; missing rate → fx_missing_rate", () => {
    expect(price(req, [t], ctx([markupFreight], { as_of: "2026-11-15" })).kind).toBe("unpriceable");
    const stale = price(req, [load({ ...tariff([fclLine("N45", "45G1", "2950", "400")]), valid_to: "2026-12-31" })], ctx([markupFreight], { as_of: "2026-11-15" }));
    expect(stale.kind === "unpriceable" && stale.reason).toBe("fx_invalid");
    const missing = price(req, [t], ctx([markupFreight], { fx: { ...fx, rates: { EUR: Dec.ONE } } }));
    expect(missing.kind === "unpriceable" && missing.reason).toBe("fx_missing_rate");
  });
  it("same-currency quotes need no FX snapshot at all", () => {
    const r = price(req, [t], ctx([markupFreight], { quote_currency: "USD", fx: null }));
    expect(r.kind).toBe("priced");
  });
  it("inconsistent shipment-level charges across composed lines reject the offer", () => {
    const t2 = load(tariff([fclLine("N45", "45G1", "2950", "400"), fclLine("N20", "22G1", "2100", "200", { charges: [c({ rate: "2100" }), c({ id: "DOC", code: "DOC", description: "Documentation", category: "DOCUMENT", basis: "PER_BL", rate: "75" })] })]));
    const r = price(input("FCL", cargo({ containers: [{ type_raw: "40HC", qty: 1 }, { type_raw: "20GP", qty: 1 }] })), [t2], ctx([markupFreight]));
    expect(r.kind === "unpriceable" && r.reason).toBe("tariff_config_error");
    expect(r.trace.excluded).toContainEqual({ key: "T1/Northwind Lines/O1", reason: "inconsistent_offer" });
  });
  it("matcher outcomes map to named reasons (lane, ambiguity)", () => {
    expect((p => p.kind === "unpriceable" && p.reason)(price({ ...req, destination: "USNYC" }, [t], ctx([markupFreight])))).toBe("out_of_scope_lane");
    const amb = load(tariff([fclLine("A", "45G1", "1", "1", { destination: { country: "NL" } }), fclLine("B", "45G1", "1", "1", { origin: { country: "CN" } })]));
    expect((p => p.kind === "unpriceable" && p.reason)(price(req, [amb], ctx([markupFreight])))).toBe("ambiguous_request");
  });
});

describe("pricing engine — PCT_OF and options", () => {
  it("percentage charges compute on the rounded referenced amount, same line", () => {
    const l = fclLine("N45", "45G1", "1000", "0", {
      charges: [c({ rate: "1000" }), c({ id: "PSS", code: "PSS", description: "Peak season", category: "SURCHARGE", basis: "PCT_OF", rate: "0.05", percent_of: ["OF"] })],
    });
    const r = price(input("FCL", cargo({ containers: [{ type_raw: "40HC", qty: 3 }] })), [load(tariff([l]))], ctx([markupFreight], { quote_currency: "USD", fx: null }));
    if (r.kind !== "priced") throw new Error(JSON.stringify(r));
    expect(r.candidates[0]!.legs[0]!.lines.find((x) => x.code === "PSS")!.buy).toEqual(money(15000n, "USD"));
  });
  it("orders options by quote total, then carrier, and presents max_options", () => {
    const lines = ["A", "B", "C", "D"].map((k, i) => fclLine(`L${k}`, "45G1", String(3000 - i * 100), "0", { carrier: `Carrier ${k}`, offer_id: `O${k}` }));
    const r = price(input("FCL", cargo({ containers: [{ type_raw: "40HC", qty: 1 }] })), [load(tariff(lines))], ctx([markupFreight], { quote_currency: "USD", fx: null }));
    if (r.kind !== "priced") throw new Error(JSON.stringify(r));
    expect(r.candidates.map((o) => o.carrier)).toEqual(["Carrier D", "Carrier C", "Carrier B", "Carrier A"]);
    expect(r.presented).toHaveLength(3);
    expect(r.presented[0]).toBe(r.candidates[0]!.id);
  });
});

describe("Codex review (engine) — fixes", () => {
  const usdCtx = (rules: MarginRule[], over: Partial<PricingContext> = {}) => ctx(rules, { quote_currency: "USD", fx: null, ...over });
  const lcl = (charges: ChargeWire[]): RateLineWire => ({ ...lclLine, charges });
  it("#1 PER_TON / PER_CBM use exact quantities; only W/M rounds up", () => {
    const t = load(tariff([lcl([c({ id: "T", basis: "PER_TON", rate: "1000" }), c({ id: "V", code: "V", basis: "PER_CBM", rate: "1000" })])]));
    const cg = cargo({ stated_total_weight: { value: "1000.001", unit: "kg" }, stated_total_volume: { value: "1.000001", unit: "cbm" } });
    const r = price(input("LCL", cg), [t], usdCtx([grossAll()].map((x) => ({ ...x, kind: "MARKUP_ON_BUY" as const, value: Dec.parse("0") }))));
    if (r.kind !== "priced") throw new Error(JSON.stringify(r));
    const lines = r.candidates[0]!.legs[0]!.lines;
    expect(lines.find((l) => l.code === "OF")!.buy).toEqual(money(100000n, "USD")); // 1.000001 t × 1000 = 1000.001 → 1000.00
    expect(lines.find((l) => l.code === "V")!.buy).toEqual(money(100000n, "USD"));
    expect(r.candidates[0]!.legs[0]!.quantities.revenue_tons!.toString()).toBe("1.001");
  });
  it("#2 (revised by the pricing review) a FLAT rule with a minimum margin is a configuration error", () => {
    // Codex engine #2 made the flat fee not count towards the minimum, which always charged FLAT + MIN
    // (EUR 50 + EUR 100 on top of cost). A flat fee IS the margin, so the combination is now rejected.
    const t = load(tariff([fclLine("N45", "45G1", "100", "0", { charges: [c({ rate: "100", currency: "EUR" })] })]));
    const flat: MarginRule = { id: "F", match: {}, kind: "FLAT", value: Dec.parse("50"), currency: "EUR", applies_to: "ALL", priority: 0, min_margin: money(10000n, "EUR") };
    const r = price(input("FCL", cargo({ containers: [{ type_raw: "40HC", qty: 1 }] })), [t], ctx([flat]));
    expect(r.kind === "unpriceable" && r.reason).toBe("tariff_config_error");
  });
  it("#3 amounts beyond the money bound are a named result, never a raw exception", () => {
    const t = load(tariff([fclLine("N45", "45G1", "999999999999", "999999999999")]));
    const r = price(input("FCL", cargo({ containers: [{ type_raw: "40HC", qty: 6 }] })), [t], usdCtx([markupFreight]));
    expect(r.kind === "unpriceable" && r.reason).toBe("pricing_capacity_exceeded");
  });
  it("#4 option ids hash the whole commercial option (quantities change the id)", () => {
    const t = load(tariff([fclLine("N45", "45G1", "2950", "400")]));
    const one = price(input("FCL", cargo({ containers: [{ type_raw: "40HC", qty: 1 }] })), [t], usdCtx([markupFreight]));
    const two = price(input("FCL", cargo({ containers: [{ type_raw: "40HC", qty: 2 }] })), [t], usdCtx([markupFreight]));
    if (one.kind !== "priced" || two.kind !== "priced") throw new Error("not priced");
    expect(one.candidates[0]!.id).toMatch(/^[0-9a-f]{64}$/);
    expect(one.candidates[0]!.id).not.toBe(two.candidates[0]!.id);
  });
  it("#6 an FX overflow is not reported as a missing rate", () => {
    // USD 990,000,000,000.00 sell ÷ 0.01 USD/EUR = EUR 99 trillion → beyond the 10^15 minor bound
    const t = load(tariff([fclLine("N45", "45G1", "900000000000", "0")]));
    const tinyRate: FxSnapshot = { ...fx, rates: { EUR: Dec.ONE, USD: Dec.parse("0.01") } };
    const r = price(input("FCL", cargo({ containers: [{ type_raw: "40HC", qty: 1 }] })), [t], ctx([markupFreight], { fx: tinyRate }));
    expect(r.kind === "unpriceable" && r.reason).toBe("pricing_capacity_exceeded");
  });
  it("#7 the wire form is canonical over object key order", () => {
    expect(JSON.stringify(toWire({ b: 1, a: { d: 2, c: 3 } }))).toBe(JSON.stringify(toWire({ a: { c: 3, d: 2 }, b: 1 })));
  });
  it("#8 an FX failure still reports the selected margin rule and the affected offer", () => {
    const t = load(tariff([fclLine("N45", "45G1", "2950", "400")]));
    const r = price(input("FCL", cargo({ containers: [{ type_raw: "40HC", qty: 1 }] })), [t], ctx([markupFreight], { fx: { ...fx, rates: { EUR: Dec.ONE } } }));
    expect(r.kind).toBe("unpriceable");
    expect(r.trace.margin_rule_ids).toEqual(["M-FCL"]);
    expect(r.trace.excluded).toContainEqual({ key: "T1/Northwind Lines/O1", reason: "fx_missing_rate" });
  });
  it("(Codex #5 rejected, spec amended) LCL accepts piece dimensions plus a stated total weight — the common real-world phrasing", () => {
    const t = load(tariff([lclLine]));
    const cg = cargo({ pieces: [{ qty: 3, length: { value: "120", unit: "cm" }, width: { value: "80", unit: "cm" }, height: { value: "150", unit: "cm" }, weight_each: null, stackable: false }], stated_total_weight: { value: "1200", unit: "kg" } });
    expect(price(input("LCL", cg), [t], ctx([grossAll()])).kind).toBe("priced");
  });
});

describe("Codex review (task 7) #7 — capacity only when every offer failure is an overflow", () => {
  it("one overflow + one invalid offer → tariff_config_error with the full trace", () => {
    const big = fclLine("BIG", "45G1", "900000000000", "900000000000", { carrier: "Big Carrier", offer_id: "OB" });
    const bad = fclLine("BAD", "45G1", "100", "0", { carrier: "Bad Carrier", offer_id: "OX", price_kind: "BUY", charges: [c({ rate: "100", currency: "EUR" })] });
    const r = price(input("FCL", cargo({ containers: [{ type_raw: "40HC", qty: 999 }] })), [load(tariff([big, bad]))],
      ctx([{ ...markupFreight, min_margin: money(100n, "USD") }], { quote_currency: "EUR" }));
    expect(r.kind === "unpriceable" && r.reason).toBe("tariff_config_error");
  });
});

describe("P1a close-out A4 — a FLAT fee joins its currency subtotal before the one FX conversion (spec §6)", () => {
  it("USD lines + USD 75 FLAT quoted in EUR → priced, one USD→EUR receipt, guard clean", () => {
    const t = load(tariff([fclLine("N45", "45G1", "2950", "400")]));
    const flat: MarginRule = { id: "F", match: {}, kind: "FLAT", value: Dec.parse("75"), currency: "USD", applies_to: "ALL", priority: 0 };
    const req = input("FCL", cargo({ containers: [{ type_raw: "40HC", qty: 1 }] }));
    const r = price(req, [t], ctx([flat]));
    if (r.kind !== "priced") throw new Error(JSON.stringify(r));
    const o = r.candidates[0]!;
    expect(o.legs[0]!.lines.every((l) => l.sell.minor === l.buy!.minor)).toBe(true); // FLAT: lines sell at buy
    expect(o.adjustments.map((l) => `${l.code}:${l.sell.currency}:${l.sell.minor}`)).toEqual(["MARGIN_FLAT:USD:7500"]);
    expect(o.totals.by_currency).toEqual([money(347500n, "USD")]); // 2,950 + 400 + 50 + 75
    expect(o.fx_conversions.map((x) => `${x.kind}:${x.from}->${x.to}:${x.input_minor}->${x.output_minor}`)).toEqual(["SELL:USD->EUR:347500->309329"]);
    expect(o.totals.quote).toEqual(convert(money(347500n, "USD"), "EUR", fx, "SELL").money);
    expect(o.totals.quote).toEqual(money(309329n, "EUR")); // USD 3,475.00 / 1.1234 = EUR 3,093.29 (Python Decimal)
    expect(guardPricing(req, [t], ctx([flat]), r)).toEqual([]);
  });
});

describe("P1a close-out A5 — margin rules use the TENANT's port groups, not the offer's tariff", () => {
  const rules: MarginRule[] = [
    { id: "asia-25", match: { origin: { group: "ASIA" } }, kind: "MARKUP_ON_BUY", value: Dec.parse("0.25"), applies_to: "ALL", priority: 0 },
    { id: "default-5", match: {}, kind: "MARKUP_ON_BUY", value: Dec.parse("0.05"), applies_to: "ALL", priority: 0 },
  ];
  const tA = load({ ...tariff([fclLine("A1", "45G1", "1000", "0", { carrier: "Carrier A", offer_id: "OA" })]), id: "TA", port_groups: { ASIA: ["CNSHA"] } });
  const tB = load({ ...tariff([fclLine("B1", "45G1", "1000", "0", { carrier: "Carrier B", offer_id: "OB" })]), id: "TB" });
  const req = input("FCL", cargo({ containers: [{ type_raw: "40HC", qty: 1 }] }));
  it("same lane and buy, only one tariff defining ASIA → both offers get the tenant's ASIA rule", () => {
    const r = price(req, [tA, tB], ctx(rules, { quote_currency: "USD", fx: null, port_groups: { ASIA: ["CNSHA"] } }));
    if (r.kind !== "priced") throw new Error(JSON.stringify(r));
    expect(r.candidates.map((o) => `${o.carrier}:${o.legs[0]!.lines[0]!.receipt.margin_rule_id}`)).toEqual(["Carrier A:asia-25", "Carrier B:asia-25"]);
    expect(r.candidates[0]!.totals.quote).toEqual(r.candidates[1]!.totals.quote);
  });
  it("a tariff's own groups never select a margin rule: tenant without ASIA → configuration error", () => {
    const r = price(req, [tA], ctx(rules, { quote_currency: "USD", fx: null }));
    expect(r.kind === "unpriceable" && r.reason).toBe("tariff_config_error");
  });
});

describe("P1a close-out A7 — validity and context errors are named precisely", () => {
  const req = input("FCL", cargo({ containers: [{ type_raw: "40HC", qty: 1 }] }), "2026-11-10");
  it("a tariff valid from next month, cargo ready before it starts → rate_not_yet_valid (was: rate_expired)", () => {
    // Since H4 (2026-11-28) a ready date inside the window prices (see "pricing date" below); one before it
    // still names the reason.
    const future = load({ ...tariff([fclLine("N45", "45G1", "2950", "400")]), valid_from: "2026-11-01" });
    const early = input("FCL", cargo({ containers: [{ type_raw: "40HC", qty: 1 }] }), "2026-10-28");
    const r = price(early, [future], ctx([markupFreight], { quote_currency: "USD", fx: null }));
    expect(r.kind === "unpriceable" && r.reason).toBe("rate_not_yet_valid");
  });
  it("max_options 0 → tariff_config_error, and the guard agrees (was: engine presented 1, guard too_many_presented)", () => {
    const t = load(tariff([fclLine("N45", "45G1", "2950", "400")]));
    const zero = ctx([markupFreight], { quote_currency: "USD", fx: null, max_options: 0 });
    const r = price(req, [t], zero);
    expect(r.kind === "unpriceable" && r.reason).toBe("tariff_config_error");
    expect(guardPricing(req, [t], zero, r)).toEqual([]);
  });
});

describe("P1a close-out A3 follow-up — a rule that would sell at cost is rejected by the engine too (audit probe 4)", () => {
  it.each([["a misspelt category", ["FRIEGHT" as ChargeCategory]], ["an empty list", [] as ChargeCategory[]]])("applies_to %s → offer rejected, tariff_config_error", (_l, applies_to) => {
    const t = load(tariff([fclLine("N45", "45G1", "2950", "400")]));
    const r = price(input("FCL", cargo({ containers: [{ type_raw: "40HC", qty: 1 }] })), [t], ctx([{ ...markupFreight, applies_to }], { quote_currency: "USD", fx: null }));
    expect(r.kind === "unpriceable" && r.reason).toBe("tariff_config_error");
    expect(r.trace.excluded).toContainEqual({ key: "T1/Northwind Lines/O1", reason: "invalid_margin_rule" });
  });
});

describe("review R1 — an unexpected throw inside pricing is a named tariff_config_error, never an escaped exception", () => {
  const req = input("FCL", cargo({ containers: [{ type_raw: "40HC", qty: 1 }] }));
  it("review R3: a programming error (TypeError on a malformed object past the loader) fails closed but is labelled internal, not tenant data", () => {
    const t = load(tariff([fclLine("N45", "45G1", "2950", "400")]));
    const broken = { ...t, lines: t.lines.map((l) => ({ ...l, charges: null as unknown as typeof l.charges })) };
    const seen: unknown[] = [];
    const r = price(req, [broken], ctx([markupFreight]), (err) => seen.push(err));
    expect(r).toMatchObject({ kind: "unpriceable", reason: "tariff_config_error", detail: "internal pricing error (TypeError)" });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBeInstanceOf(TypeError); // the caller gets the error itself, stack included, for its log
  });
  it("review R3: data a validating helper rejects (a malformed pricing date) keeps its data detail, and is not reported as internal", () => {
    const t = load(tariff([fclLine("N45", "45G1", "2950", "400")]));
    const seen: unknown[] = [];
    const r = price(req, [t], ctx([markupFreight], { as_of: "2026-10-2x" }), (err) => seen.push(err));
    expect(r).toMatchObject({ kind: "unpriceable", reason: "tariff_config_error", detail: "pricing failed on the tenant's data: not a calendar date: '2026-10-2x'" });
    expect(seen).toEqual([]);
  });
  it("review R3: a broken internal invariant ('internal: …') is labelled internal too", () => {
    const t = load(tariff([fclLine("N45", "45G1", "2950", "400")]));
    const trap = ctx([markupFreight]);
    Object.defineProperty(trap, "margin_rules", { get: () => { throw new Error("internal: invariant broken"); } });
    const seen: unknown[] = [];
    const r = price(req, [t], trap, (err) => seen.push(err));
    expect(r).toMatchObject({ kind: "unpriceable", reason: "tariff_config_error", detail: "internal pricing error (Error)" });
    expect(seen).toHaveLength(1);
  });
  it("a tariff line naming an undefined port group 'toString' (bypassing the loader) does not throw", () => {
    const t = load(tariff([fclLine("N45", "45G1", "2950", "400")]));
    const odd = { ...t, lines: t.lines.map((l) => ({ ...l, origin: { group: "toString" } })) };
    const req = input("FCL", cargo({ containers: [{ type_raw: "40HC", qty: 1 }] }));
    expect(() => price(req, [odd as typeof t], ctx([markupFreight]))).not.toThrow();
  });
});

describe("AIR tariffs next to sea tariffs (P1b air T3/T4)", () => {
  const airLine: RateLineWire = {
    id: "A1", offer_id: "AO1", mode: "AIR", carrier: "Linkair", origin: { iata: "AMS" }, destination: { iata: "JFK" },
    priority: 0, price_kind: "BUY", source_ref: "linkair.xlsx!R2", volume_divisor: "6000",
    charges: [
      c({ id: "AF", code: "AF", description: "Air freight", basis: "PER_KG_CHARGEABLE", rate: "4.80", min: "75.00", currency: "EUR", breaks: [{ min_kg: "45", rate: "3.90" }] }),
      c({ id: "AWC", code: "AWC", description: "AWB fee", category: "DOCUMENT", basis: "PER_SHIPMENT", rate: "35.00", currency: "EUR" }),
    ],
  };
  it("an air request prices against an air tariff (stated 259 kg / 1.75746 m³ → CW 293.0 → Q45 3.90 = 1,142.70 + AWB 35.00, 10 % on freight)", () => {
    const air: PriceInput = {
      mode: "AIR", origin: "AMS", destination: "JFK", ready_date: null,
      cargo: normalizeCargo(cargo({ stated_total_weight: { value: "259", unit: "kg" }, stated_total_volume: { value: "1.75746", unit: "cbm" } })),
    };
    const airRule: MarginRule = { ...markupFreight, id: "M-AIR", match: { mode: "AIR" } };
    const r = price(air, [load(tariff([airLine]))], ctx([airRule]));
    expect(r.kind === "priced" && toWire(r.candidates[0]!.totals.quote)).toEqual({ currency: "EUR", minor: "129197" }); // 1,142.70 × 1.1 = 1,256.97 + 35.00
  });
  it("an air tariff in the snapshot never disturbs a sea quote", () => {
    const sea = price(input("FCL", cargo({ containers: [{ type_raw: "40HC", qty: 1 }] })), [load(tariff([fclLine("F45", "45G1", "2000", "300"), airLine]))], ctx([markupFreight]));
    expect(sea.kind).toBe("priced");
  });
});

describe("pricing date — rates apply on the shipping date (ASSUMPTIONS H4, owner decision 2026-11-28)", () => {
  // A second-quarter tariff, quoted in March: forwarders quote forward rates ("valid from 1 April").
  const q2 = load({ ...tariff([fclLine("N45", "45G1", "2950", "400")]), version: "2027-Q2", valid_from: "2027-04-01", valid_to: "2027-06-30" });
  const march = ctx([markupFreight], { as_of: "2027-03-10", quote_currency: "USD", fx: null });
  const fortyHc = cargo({ containers: [{ type_raw: "40HC", qty: 1 }] });
  it("a March request with cargo ready in April prices from the tariff valid April–June", () => {
    const r = price(input("FCL", fortyHc, "2027-04-12"), [q2], march);
    if (r.kind !== "priced") throw new Error(JSON.stringify(r));
    expect(r.candidates).toHaveLength(1);
    expect(r.trace.pricing_date).toBe("2027-04-12");
  });
  it("the receipt (trace) records the pricing date and which date it came from", () => {
    expect(price(input("FCL", fortyHc, "2027-04-12"), [q2], march).trace).toMatchObject({ as_of: "2027-03-10", pricing_date: "2027-04-12", pricing_date_source: "ready_date" });
    expect(price(input("FCL", fortyHc), [q2], march).trace).toMatchObject({ as_of: "2027-03-10", pricing_date: "2027-03-10", pricing_date_source: "as_of" });
  });
  it("the same request with no ready date → rate_not_yet_valid (priced on the quote date)", () => {
    const r = price(input("FCL", fortyHc), [q2], march);
    expect(r.kind === "unpriceable" && r.reason).toBe("rate_not_yet_valid");
  });
  it("a ready date in the past prices at the as-of date, not at the ready date", () => {
    const q1 = load({ ...tariff([fclLine("N45", "45G1", "2950", "400")]), version: "2027-Q1", valid_from: "2027-03-01", valid_to: "2027-03-31" });
    const r = price(input("FCL", fortyHc, "2027-02-20"), [q1], march); // Q1 started after the stated ready date
    if (r.kind !== "priced") throw new Error(JSON.stringify(r));
    expect(r.trace).toMatchObject({ pricing_date: "2027-03-10", pricing_date_source: "as_of" });
  });
  it("a forward option states when its rates start; its validity stays min(as-of + validity days, line end)", () => {
    const r = price(input("FCL", fortyHc, "2027-04-12"), [q2], march);
    if (r.kind !== "priced") throw new Error(JSON.stringify(r));
    expect(r.candidates[0]!.rates_valid_from).toBe("2027-04-01");
    expect(r.candidates[0]!.valid_until).toBe("2027-03-24"); // 10 Mar + 14 days, before the line's 30 Jun end
  });
  it("an option whose rates already apply on the as-of carries no start date (its id is unchanged)", () => {
    const q1 = load({ ...tariff([fclLine("N45", "45G1", "2950", "400")]), version: "2027-Q1", valid_from: "2027-03-01", valid_to: "2027-03-31" });
    const r = price(input("FCL", fortyHc, "2027-03-20"), [q1], march);
    if (r.kind !== "priced") throw new Error(JSON.stringify(r));
    expect(Object.hasOwn(r.candidates[0]!, "rates_valid_from")).toBe(false);
  });
  it("FX is taken at quoting time: a snapshot of the as-of converts a forward rate 33 days ahead", () => {
    const eur = ctx([markupFreight], { as_of: "2027-03-10", fx: { ...fx, as_of: "2027-03-10" } }); // stale on 12 Apr (max 7 days)
    const r = price(input("FCL", fortyHc, "2027-04-12"), [q2], eur);
    if (r.kind !== "priced") throw new Error(JSON.stringify(r));
    expect(r.trace.fx_age_days).toBe(0);
    expect(r.candidates[0]!.fx_conversions[0]!.as_of).toBe("2027-03-10");
  });
  it("cargo ready after every rate expires → rate_expired, never an expired rate (fixture m25)", () => {
    const r = price(input("FCL", fortyHc, "2027-07-15"), [q2], march);
    expect(r.kind === "unpriceable" && r.reason).toBe("rate_expired");
  });
});
