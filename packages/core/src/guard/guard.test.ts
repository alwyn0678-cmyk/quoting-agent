import { describe, it, expect } from "vitest";
import { checkInvariants, containsCanary } from "./guard.js";
import { formatMoney } from "../draft/render.js";
import { money } from "../money/money.js";
import { Dec } from "../money/dec.js";
import { loadTariff, type ChargeWire } from "../tariff/model.js";
import { normalizeCargo } from "../request/normalize.js";
import { price, type PriceInput, type PricingContext } from "../pricing/engine.js";
import { lineSell, type MarginRule } from "../margin/margin.js";
import type { RouteOption } from "../pricing/types.js";

describe("guard v2", () => {
  it("detects the canary anywhere in an output (incl. inside bigint-bearing structures)", () => {
    expect(containsCanary({ a: [{ b: "ok QA-CANARY-1 here" }] }, "QA-CANARY-1")).toBe(true);
    expect(containsCanary({ a: 1n }, "QA-CANARY-1")).toBe(false);
  });
});

const MARKUP: MarginRule = { id: "M", match: {}, kind: "MARKUP_ON_BUY", value: Dec.parse("0.1"), applies_to: "ALL", priority: 0 };

/** 1 × 40HC CNSHA→NLRTM on a USD BUY line (OF + BAF per container, DOC per B/L), quoted in USD on
 *  2026-10-21, 10 % markup on everything unless `rules` says otherwise; the tariff starts `valid_from`
 *  and the request states `ready_date`. */
function setup({ of = "2950", baf = "400", doc = "50", rules = [MARKUP], valid_from = "2026-10-01", ready_date = null }: { of?: string; baf?: string; doc?: string; rules?: MarginRule[]; valid_from?: string; ready_date?: string | null } = {}) {
  const charge = (over: Partial<ChargeWire>): ChargeWire => ({ id: "OF", code: "OF", description: "Ocean freight", category: "FREIGHT", basis: "PER_CONTAINER", rate: of, currency: "USD", ...over });
  const t = loadTariff({
    id: "T", tenant_id: "x", version: "v", source: { kind: "k", ref: "r" }, valid_from, valid_to: "2026-12-31", port_groups: {},
    lines: [{
      id: "L", offer_id: "O", mode: "FCL", carrier: "C", origin: { unlocode: "CNSHA" }, destination: { unlocode: "NLRTM" }, equipment: "45G1",
      priority: 0, price_kind: "BUY", source_ref: "s",
      charges: [
        charge({}),
        charge({ id: "BAF", code: "BAF", description: "Bunker adjustment", category: "SURCHARGE", rate: baf }),
        charge({ id: "DOC", code: "DOC", description: "Documentation", category: "DOCUMENT", basis: "PER_BL", rate: doc }),
      ],
    }],
  });
  if (!t.ok) throw new Error(t.errors.join("; "));
  const ctx: PricingContext = {
    as_of: "2026-10-21", quote_currency: "USD", max_options: 3, quote_validity_days: 14, fx: null,
    margin_rules: rules, port_groups: {},
  };
  const cargo = normalizeCargo({ containers: [{ type_raw: "40HC", qty: 1 }], pieces: [], stated_total_weight: null, stated_total_volume: null, commodity: null, dangerous_goods: null, temperature_controlled: null });
  const input: PriceInput = { mode: "FCL", origin: "CNSHA", destination: "NLRTM", cargo, ready_date };
  /** A fresh priced result (fresh objects, so a test may mutate it); `as` prices another request. */
  const priced = (as: PriceInput = input) => {
    const r = price(as, [t.tariff], ctx);
    if (r.kind !== "priced") throw new Error(JSON.stringify(r));
    return r;
  };
  return { tariffs: [t.tariff], ctx, input, priced };
}

/** Move an option's USD subtotal and quote total by `delta`, so every sum invariant still holds. */
function shiftTotals(o: RouteOption, delta: bigint): void {
  o.totals.by_currency = [money(o.totals.by_currency[0]!.minor + delta, "USD")];
  o.totals.quote = money(o.totals.quote.minor + delta, "USD");
}

describe("guard — a zero quote is never sent (P1a close-out A2)", () => {
  it("a priced result whose quote total is 0 (zero-rated tariff) → zero_total", () => {
    const { tariffs, ctx, input, priced } = setup({ of: "0", baf: "0", doc: "0" });
    const r = priced();
    expect(r.candidates[0]!.totals.quote.minor).toBe(0n);
    expect(checkInvariants(input, tariffs, ctx, r)).toEqual(["zero_total"]);
  });
});

describe("guard — recomputes every line independently (P1a close-out A6)", () => {
  it("a real result passes the recompute", () => {
    const { tariffs, ctx, input, priced } = setup();
    expect(checkInvariants(input, tariffs, ctx, priced())).toEqual([]);
  });
  it("one line's amount off by 1 minor unit, every sum kept consistent → line_recompute", () => {
    const { tariffs, ctx, input, priced } = setup();
    const sellOff = priced();
    const o = sellOff.candidates[0]!;
    const l = o.legs[0]!.lines[0]!;
    l.sell = money(l.sell.minor + 1n, "USD");
    shiftTotals(o, 1n);
    expect(checkInvariants(input, tariffs, ctx, sellOff)).toEqual(["line_recompute"]);
    const buyOff = priced();
    const b = buyOff.candidates[0]!.legs[0]!.lines[0]!;
    b.buy = money(b.buy!.minor - 1n, "USD"); // still sold above buy; no sum involves buy
    expect(checkInvariants(input, tariffs, ctx, buyOff)).toEqual(["line_recompute"]);
  });
  it("a container line whose quantity differs from the request (amounts consistent with it) → container_count", () => {
    const { tariffs, ctx, input, priced } = setup();
    const r = priced();
    const o = r.candidates[0]!;
    const l = o.legs[0]!.lines.find((x) => x.basis === "PER_CONTAINER")!;
    const before = l.sell.minor;
    l.qty = Dec.fromInt(2);
    l.buy = money(2n * l.buy!.minor, "USD");
    l.sell = lineSell(l.buy, "FREIGHT", ctx.margin_rules[0]!);
    shiftTotals(o, l.sell.minor - before);
    expect(checkInvariants(input, tariffs, ctx, r)).toEqual(["container_count"]);
  });
});

describe("guard — an option holds exactly the charges its rate lines produce (P1a close-out A6 follow-up)", () => {
  it("a dropped surcharge, totals adjusted to stay consistent → line_set_mismatch", () => {
    const { tariffs, ctx, input, priced } = setup();
    const r = priced();
    const o = r.candidates[0]!;
    const lines = o.legs[0]!.lines;
    const baf = lines.find((l) => l.code === "BAF")!;
    o.legs[0]!.lines = lines.filter((l) => l !== baf);
    shiftTotals(o, -baf.sell.minor);
    expect(checkInvariants(input, tariffs, ctx, r)).toEqual(["line_set_mismatch"]);
  });
  it("an extra (duplicated) line, totals adjusted → line_set_mismatch", () => {
    const { tariffs, ctx, input, priced } = setup();
    const r = priced();
    const o = r.candidates[0]!;
    const doc = o.legs[0]!.lines.find((l) => l.code === "DOC")!;
    o.legs[0]!.lines.push({ ...doc });
    shiftTotals(o, doc.sell.minor);
    expect(checkInvariants(input, tariffs, ctx, r)).toEqual(["line_set_mismatch"]);
  });
});

describe("guard — margin adjustment lines are recomputed from the tenant rule (P1a close-out A6 follow-up)", () => {
  const flat: MarginRule = { id: "F", match: {}, kind: "FLAT", value: Dec.parse("75"), currency: "USD", applies_to: "ALL", priority: 0 };
  const minimum: MarginRule = { ...MARKUP, id: "MIN", min_margin: money(50000n, "USD") }; // 10 % of 3,400 = 340 < 500 → top-up 160
  it.each([["FLAT fee", flat, "MARGIN_FLAT", 7500n], ["minimum-margin top-up", minimum, "MARGIN_ADJ", 16000n]] as const)(
    "%s: the real line passes; +1 minor unit (totals adjusted) → line_recompute; removed → line_set_mismatch",
    (_label, rule, code, amount) => {
      const { tariffs, ctx, input, priced } = setup({ rules: [rule] });
      const clean = priced();
      expect(clean.candidates[0]!.adjustments.map((a) => `${a.code}:${a.sell.minor}`)).toEqual([`${code}:${amount}`]);
      expect(checkInvariants(input, tariffs, ctx, clean)).toEqual([]);
      const off = priced();
      const o = off.candidates[0]!;
      o.adjustments[0]!.sell = money(amount + 1n, "USD");
      shiftTotals(o, 1n);
      expect(checkInvariants(input, tariffs, ctx, off)).toEqual(["line_recompute"]);
      const gone = priced();
      const g = gone.candidates[0]!;
      g.adjustments = [];
      shiftTotals(g, -amount);
      expect(checkInvariants(input, tariffs, ctx, gone)).toEqual(["line_set_mismatch"]);
    },
  );
});

describe("money formatting", () => {
  it("formats exactly in the tenant locale with the currency code", () => {
    expect(formatMoney(money(876803n, "EUR"), "nl-NL")).toBe("EUR 8.768,03");
    expect(formatMoney(money(876803n, "EUR"), "en-GB")).toBe("EUR 8,768.03");
    expect(formatMoney(money(1654n, "JPY"), "en-US")).toBe("JPY 1,654");
  });
});

describe("guard — FX receipts are recomputed from the snapshot (review R1)", () => {
  const fx = { base: "EUR" as const, rates: { EUR: Dec.ONE, USD: Dec.parse("1.1234") }, source: "ECB", as_of: "2026-10-21" };
  const base = setup({ rules: [] });
  const sellTariff = loadTariff({
    id: "TS", tenant_id: "x", version: "v", source: { kind: "k", ref: "r" }, valid_from: "2026-10-01", valid_to: "2026-12-31", port_groups: {},
    lines: [{
      id: "LS", offer_id: "OS", mode: "FCL", carrier: "C", origin: { unlocode: "CNSHA" }, destination: { unlocode: "NLRTM" }, equipment: "45G1",
      priority: 0, price_kind: "SELL", source_ref: "s",
      charges: [{ id: "OF", code: "OF", description: "Ocean freight", category: "FREIGHT", basis: "PER_CONTAINER", rate: "3000", currency: "USD" }],
    }],
  });
  if (!sellTariff.ok) throw new Error(sellTariff.errors.join("; "));
  const tariffs = [sellTariff.tariff];
  const ctx: PricingContext = { ...base.ctx, quote_currency: "EUR", fx };
  const priced = () => {
    const r = price(base.input, tariffs, ctx);
    if (r.kind !== "priced") throw new Error(JSON.stringify(r));
    return r;
  };
  it("a clean USD→EUR SELL conversion passes", () => {
    const r = priced();
    expect(r.candidates[0]!.fx_conversions.length).toBe(1);
    expect(checkInvariants(base.input, tariffs, ctx, r)).toEqual([]);
  });
  it("a SELL receipt lowered by EUR 500 with the total moved along → fx_total_mismatch", () => {
    const r = priced();
    const o = r.candidates[0]!;
    const rc = o.fx_conversions[0]!;
    o.fx_conversions = [{ ...rc, output_minor: (BigInt(rc.output_minor) - 50000n).toString() }];
    o.totals.quote = money(o.totals.quote.minor - 50000n, "EUR");
    expect(checkInvariants(base.input, tariffs, ctx, r)).toEqual(["fx_total_mismatch"]);
  });
  it("a receipt claiming a different rate than the snapshot → fx_total_mismatch", () => {
    const r = priced();
    const o = r.candidates[0]!;
    o.fx_conversions = [{ ...o.fx_conversions[0]!, rate_to: "1.5" }];
    expect(checkInvariants(base.input, tariffs, ctx, r)).toEqual(["fx_total_mismatch"]);
  });
});

describe("guard — validity is recomputed on the pricing date, independently (H4)", () => {
  // Quoted 21 Oct for cargo ready 10 Nov, from a tariff that starts 1 Nov.
  const forward = () => setup({ valid_from: "2026-11-01", ready_date: "2026-11-10" });
  it("a real forward-rate result passes", () => {
    const { tariffs, ctx, input, priced } = forward();
    expect(checkInvariants(input, tariffs, ctx, priced())).toEqual([]);
  });
  it("a receipt whose pricing date was tampered to the quote date → pricing_date_mismatch", () => {
    const { tariffs, ctx, input, priced } = forward();
    const r = priced();
    r.trace.pricing_date = "2026-10-21";
    r.trace.pricing_date_source = "as_of";
    expect(checkInvariants(input, tariffs, ctx, r)).toEqual(["pricing_date_mismatch"]);
  });
  it("a quote priced on a tampered pricing date (a ready date the request does not state) → rate_validity", () => {
    const { tariffs, ctx, input, priced } = forward();
    const r = priced({ ...input, ready_date: "2026-11-10" });
    const unstated: PriceInput = { ...input, ready_date: null }; // the request priced on 21 Oct: the rate has not started
    expect(checkInvariants(unstated, tariffs, ctx, r).sort()).toEqual(["pricing_date_mismatch", "rate_validity"]);
  });
  it("an option that hides, or invents, the start of its rates → rate_validity", () => {
    const { tariffs, ctx, input, priced } = forward();
    const hidden = priced();
    delete hidden.candidates[0]!.rates_valid_from;
    expect(checkInvariants(input, tariffs, ctx, hidden)).toEqual(["rate_validity"]);
    const current = setup();
    const invented = current.priced();
    invented.candidates[0]!.rates_valid_from = "2026-11-01";
    expect(checkInvariants(current.input, current.tariffs, current.ctx, invented)).toEqual(["rate_validity"]);
  });
});
