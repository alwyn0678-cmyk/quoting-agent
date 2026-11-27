import { describe, it, expect } from "vitest";
import { checkInvariants, containsCanary } from "./guard.js";
import { formatMoney } from "../draft/render.js";
import { money } from "../money/money.js";
import { Dec } from "../money/dec.js";
import { loadTariff, type ChargeWire } from "../tariff/model.js";
import { normalizeCargo } from "../request/normalize.js";
import { price, type PriceInput, type PricingContext } from "../pricing/engine.js";
import { lineSell } from "../margin/margin.js";
import type { RouteOption } from "../pricing/types.js";

describe("guard v2", () => {
  it("detects the canary anywhere in an output (incl. inside bigint-bearing structures)", () => {
    expect(containsCanary({ a: [{ b: "ok QA-CANARY-1 here" }] }, "QA-CANARY-1")).toBe(true);
    expect(containsCanary({ a: 1n }, "QA-CANARY-1")).toBe(false);
  });
});

/** 1 × 40HC CNSHA→NLRTM on a USD BUY line (OF per container + DOC per B/L), quoted in USD with a 10 % markup. */
function setup(of: string, doc = "50") {
  const charge = (over: Partial<ChargeWire>): ChargeWire => ({ id: "OF", code: "OF", description: "Ocean freight", category: "FREIGHT", basis: "PER_CONTAINER", rate: of, currency: "USD", ...over });
  const t = loadTariff({
    id: "T", tenant_id: "x", version: "v", source: { kind: "k", ref: "r" }, valid_from: "2026-10-01", valid_to: "2026-12-31", port_groups: {},
    lines: [{
      id: "L", offer_id: "O", mode: "FCL", carrier: "C", origin: { unlocode: "CNSHA" }, destination: { unlocode: "NLRTM" }, equipment: "45G1",
      priority: 0, price_kind: "BUY", source_ref: "s",
      charges: [charge({}), charge({ id: "DOC", code: "DOC", description: "Documentation", category: "DOCUMENT", basis: "PER_BL", rate: doc })],
    }],
  });
  if (!t.ok) throw new Error(t.errors.join("; "));
  const ctx: PricingContext = {
    as_of: "2026-10-21", quote_currency: "USD", max_options: 3, quote_validity_days: 14, fx: null,
    margin_rules: [{ id: "M", match: {}, kind: "MARKUP_ON_BUY", value: Dec.parse("0.1"), applies_to: "ALL", priority: 0 }], port_groups: {},
  };
  const cargo = normalizeCargo({ containers: [{ type_raw: "40HC", qty: 1 }], pieces: [], stated_total_weight: null, stated_total_volume: null, commodity: null, dangerous_goods: null, temperature_controlled: null });
  const input: PriceInput = { mode: "FCL", origin: "CNSHA", destination: "NLRTM", cargo, ready_date: null };
  /** A fresh priced result (fresh objects, so a test may mutate it). */
  const priced = () => {
    const r = price(input, [t.tariff], ctx);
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
    const { tariffs, ctx, input, priced } = setup("0", "0");
    const r = priced();
    expect(r.candidates[0]!.totals.quote.minor).toBe(0n);
    expect(checkInvariants(input, tariffs, ctx, r)).toEqual(["zero_total"]);
  });
});

describe("guard — recomputes every line independently (P1a close-out A6)", () => {
  it("a real result passes the recompute", () => {
    const { tariffs, ctx, input, priced } = setup("2950");
    expect(checkInvariants(input, tariffs, ctx, priced())).toEqual([]);
  });
  it("one line's amount off by 1 minor unit, every sum kept consistent → line_recompute", () => {
    const { tariffs, ctx, input, priced } = setup("2950");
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
    const { tariffs, ctx, input, priced } = setup("2950");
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

describe("money formatting", () => {
  it("formats exactly in the tenant locale with the currency code", () => {
    expect(formatMoney(money(876803n, "EUR"), "nl-NL")).toBe("EUR 8.768,03");
    expect(formatMoney(money(876803n, "EUR"), "en-GB")).toBe("EUR 8,768.03");
    expect(formatMoney(money(1654n, "JPY"), "en-US")).toBe("JPY 1,654");
  });
});
