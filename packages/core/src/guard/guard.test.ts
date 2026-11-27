import { describe, it, expect } from "vitest";
import { checkInvariants, containsCanary } from "./guard.js";
import { formatMoney } from "../draft/render.js";
import { money } from "../money/money.js";
import { Dec } from "../money/dec.js";
import { loadTariff } from "../tariff/model.js";
import { normalizeCargo } from "../request/normalize.js";
import { price, type PricingContext } from "../pricing/engine.js";

describe("guard v2", () => {
  it("detects the canary anywhere in an output (incl. inside bigint-bearing structures)", () => {
    expect(containsCanary({ a: [{ b: "ok QA-CANARY-1 here" }] }, "QA-CANARY-1")).toBe(true);
    expect(containsCanary({ a: 1n }, "QA-CANARY-1")).toBe(false);
  });
});

describe("guard — a zero quote is never sent (P1a close-out A2)", () => {
  it("a priced result whose quote total is 0 → zero_total", () => {
    const t = loadTariff({
      id: "T", tenant_id: "x", version: "v", source: { kind: "k", ref: "r" }, valid_from: "2026-10-01", valid_to: "2026-12-31", port_groups: {},
      lines: [{
        id: "L", offer_id: "O", mode: "FCL", carrier: "C", origin: { unlocode: "CNSHA" }, destination: { unlocode: "NLRTM" }, equipment: "45G1",
        priority: 0, price_kind: "BUY", source_ref: "s",
        charges: [{ id: "OF", code: "OF", description: "Ocean freight", category: "FREIGHT", basis: "PER_CONTAINER", rate: "0", currency: "USD" }],
      }],
    });
    if (!t.ok) throw new Error(t.errors.join("; "));
    const ctx: PricingContext = {
      as_of: "2026-10-21", quote_currency: "USD", max_options: 3, quote_validity_days: 14, fx: null,
      margin_rules: [{ id: "M", match: {}, kind: "MARKUP_ON_BUY", value: Dec.parse("0.1"), applies_to: "ALL", priority: 0 }], port_groups: {},
    };
    const cargo = normalizeCargo({ containers: [{ type_raw: "40HC", qty: 1 }], pieces: [], stated_total_weight: null, stated_total_volume: null, commodity: null, dangerous_goods: null, temperature_controlled: null });
    const r = price({ mode: "FCL", origin: "CNSHA", destination: "NLRTM", cargo, ready_date: null }, [t.tariff], ctx);
    expect(r.kind === "priced" && r.candidates[0]!.totals.quote.minor).toBe(0n);
    expect(checkInvariants(r, [t.tariff], ctx)).toContain("zero_total");
  });
});

describe("money formatting", () => {
  it("formats exactly in the tenant locale with the currency code", () => {
    expect(formatMoney(money(876803n, "EUR"), "nl-NL")).toBe("EUR 8.768,03");
    expect(formatMoney(money(876803n, "EUR"), "en-GB")).toBe("EUR 8,768.03");
    expect(formatMoney(money(1654n, "JPY"), "en-US")).toBe("JPY 1,654");
  });
});
