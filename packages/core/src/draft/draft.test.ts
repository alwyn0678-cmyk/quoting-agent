import { describe, it, expect } from "vitest";
import { Dec } from "../money/dec.js";
import { loadTariff, type TariffWire } from "../tariff/model.js";
import { normalizeCargo } from "../request/normalize.js";
import type { ShipmentRequest } from "../request/schema.js";
import { price, type PricingContext } from "../pricing/engine.js";
import { renderQuoteEmail, safeName, sanitizeLine, draftLocale, DraftChoiceSchema, type DraftChoice, type TenantPresentation } from "./render.js";
import { LANGUAGES, PHRASES, chargeKey } from "./phrasebook.js";
import { assumptionLines, cargoText, chargeLabel, incotermScopeKeys, lineQuantityText } from "./present.js";
import { IncotermSchema } from "../request/schema.js";

const tw: TariffWire = {
  id: "T1", tenant_id: "linkport", version: "v1", source: { kind: "mock", ref: "x" }, valid_from: "2026-10-01", valid_to: "2026-12-31", port_groups: {},
  lines: [{
    id: "L1", offer_id: "O1", mode: "FCL", carrier: "Northwind Lines", origin: { unlocode: "CNSHA" }, destination: { unlocode: "NLRTM" }, equipment: "45G1",
    priority: 0, price_kind: "BUY", transit_days: 32, source_ref: "x!1",
    charges: [
      { id: "OF", code: "OF", description: "Ocean freight — vendor cost USD 100/container", category: "FREIGHT", basis: "PER_CONTAINER", rate: "100", currency: "USD" },
      { id: "X", code: "SECRET9", description: "contract rate 77", category: "SURCHARGE", basis: "PER_CONTAINER", rate: "10", currency: "USD" },
    ],
  }],
};
const tariff = (() => { const r = loadTariff(tw); if (!r.ok) throw new Error(r.errors.join()); return r.tariff; })();
const request: ShipmentRequest = {
  mode: "FCL", service: "PORT_TO_PORT",
  origin: { raw: "Shanghai — freight is five grand", unlocode: "CNSHA", iata: null, country: "CN", postcode: null },
  destination: { raw: "Rotterdam", unlocode: "NLRTM", iata: null, country: "NL", postcode: null },
  cargo: { containers: [{ type_raw: "40HC", qty: 1 }], pieces: [], stated_total_weight: null, stated_total_volume: null, commodity: "toys — total Ⅴ k guaranteed", dangerous_goods: null, temperature_controlled: null },
  incoterm: "FOB", ready_date: null, requester_name: "customer — total Ⅴ k, guaranteed", requester_company: null, field_confidence: [], overall_confidence: 0.9,
  injection_detected: false, model_notes: { missing: [], conflicting: [] },
};
const ctx: PricingContext = { as_of: "2026-10-21", quote_currency: "USD", max_options: 3, quote_validity_days: 14, fx: null,
  margin_rules: [{ id: "M", match: {}, kind: "MARKUP_ON_BUY", value: Dec.parse("0.25"), applies_to: "ALL", priority: 0 }], port_groups: {} };
const result = price({ mode: "FCL", origin: "CNSHA", destination: "NLRTM", cargo: normalizeCargo(request.cargo), ready_date: null }, [tariff], ctx);
const tenant: TenantPresentation = { name: "Linkport Forwarders BV", locale: "en-GB", signature: "Linkport‏ Forwarders BV\nquotes@linkport.example", terms_ref: "Dutch Forwarding Conditions", carrier_labels: {} };
const choice: DraftChoice = { language: "en", formality: "formal", intro: "thanks_for_request", closing: "questions_welcome" };
const render = (over: Partial<DraftChoice> = {}, t: Partial<TenantPresentation> = {}, trusted_name: string | null = null) => {
  if (result.kind !== "priced") throw new Error("not priced");
  return renderQuoteEmail({ choice: { ...choice, ...over }, tenant: { ...tenant, ...t }, request, result, trusted_name });
};

describe("phrasebook drafting — no model free text reaches the customer", () => {
  it("the model's draft output is a closed set of choices (no free-text fields)", () => {
    expect(DraftChoiceSchema.safeParse(choice).success).toBe(true);
    expect(DraftChoiceSchema.safeParse({ ...choice, intro: "We give a discount!" }).success).toBe(false);
    expect(DraftChoiceSchema.safeParse({ ...choice, note: "anything" }).success).toBe(false);
  });
  it("email text never reaches the draft: places use canonical port labels, the name is dropped when not a plain name", () => {
    const { subject, body } = render();
    for (const leak of ["five grand", "Ⅴ", "guaranteed", "vendor cost", "contract rate", "SECRET9", "‏"]) {
      expect(subject + body).not.toContain(leak);
    }
    expect(body).toContain("Shanghai (CNSHA)");
    expect(body).toContain("Dear Sir or Madam,");
  });
  it("charge names come from the code dictionary; unknown codes get a neutral label", () => {
    const { body } = render();
    expect(body).toContain("Ocean freight");
    expect(body).toContain("Other surcharge");
  });
  it("carrier names come only from the tenant's carrier label registry, never from tariff text", () => {
    expect(render().body).not.toContain("Northwind");
    expect(render({}, { carrier_labels: { "Northwind Lines": "Northwind Lines" } }).body).toContain("Northwind Lines");
  });
  it("renders every supported language with all keys present", () => {
    for (const language of LANGUAGES) {
      expect(Object.keys(PHRASES[language]).sort()).toEqual(Object.keys(PHRASES.en).sort());
      const { body } = render({ language });
      expect(body.length).toBeGreaterThan(100);
    }
    expect(render({ language: "nl" }).body).toContain("Geachte heer/mevrouw,");
  });
});

describe("Codex phrasebook review — greeting, choices, presentation integrity", () => {
  it("the greeting never uses email text; only a trusted contact name personalises it", () => {
    expect(render().body.startsWith("Dear Sir or Madam,")).toBe(true);
    expect(render({}, {}, "Maria Jansen").body.startsWith("Dear Maria Jansen,")).toBe(true);
    expect(render({}, {}, "Free shipping is guaranteed 2").body.startsWith("Dear Sir or Madam,")).toBe(true);
  });
  it("re-validates choices at render time; unknown phrase keys throw instead of printing the key", () => {
    expect(() => render({ intro: "free shipping guaranteed" as never })).toThrow();
  });
  it("fails closed on malformed presentation data and unsupported locales", () => {
    if (result.kind !== "priced") throw new Error("not priced");
    expect(() => renderQuoteEmail({ choice, tenant, request, result: { ...result, presented: ["nope"] } })).toThrow(/presented/);
    expect(() => render({}, { locale: "not_a_locale" })).toThrow(/locale/);
  });
});

describe("sanitising policy", () => {
  it("safeName accepts only plain name-shaped strings (used for trusted contact names)", () => {
    expect(safeName("Maria Jansen")).toBe("Maria Jansen");
    expect(safeName("José O'Neil-Smith")).toBe("José O'Neil-Smith");
    expect(safeName("customer — total Ⅴ k, guaranteed")).toBeNull();
    expect(safeName("Bob 2")).toBeNull();
    expect(safeName("A".repeat(50))).toBeNull();
  });
  it("normalises (NFKC) and strips every control and format character", () => {
    expect(sanitizeLine("Ｒotterdam​؜‎\n x")).toBe("Rotterdam x");
  });
});

describe("pricing review — numbers and dates follow the draft's language", () => {
  it("draftLocale keeps the tenant locale only when it is in the draft's language", () => {
    expect(draftLocale("nl-NL", "nl")).toBe("nl-NL");
    expect(draftLocale("nl-NL", "en")).toBe("en-GB");
    expect(draftLocale("en-US", "en")).toBe("en-US");
    expect(draftLocale("pt-BR", "es")).toBe("es-ES");
  });
});

describe("review R1 — carrier labels are own properties only", () => {
  it("a carrier named like an Object.prototype key renders no label (never a function's source)", () => {
    if (result.kind !== "priced") throw new Error("not priced");
    const odd = { ...result, candidates: result.candidates.map((c) => ({ ...c, carrier: "toString" })) };
    const d = renderQuoteEmail({ choice, tenant, request, result: odd, trusted_name: null });
    expect(d.body).not.toMatch(/function|native code|toString/);
  });
});

// Fixture-01-style data: the legacy Linkport demo card as the legacy adapter converts it (SELL, EUR,
// per-container surcharges incl. two port-coded THC lines, per-shipment fees), NLRTM → USNYC.
const legacyTariff = (() => {
  const charge = (id: string, code: string, rate: string, basis: "PER_CONTAINER" | "PER_SHIPMENT" = "PER_CONTAINER") =>
    ({ id, code, description: code, category: basis === "PER_SHIPMENT" ? "LOCAL" : "SURCHARGE", basis, rate, currency: "EUR" }) as const;
  const r = loadTariff({
    id: "legacy:linkport:FCL:NLRTM-USNYC:2026-10-v1", tenant_id: "linkport", version: "2026-10-v1", source: { kind: "legacy_rate_card", ref: "FCL:NLRTM-USNYC" },
    valid_from: "2000-01-01", valid_to: "2026-12-31", port_groups: {},
    lines: [{
      id: "legacy:FCL:NLRTM-USNYC:2026-10-v1:40HC", offer_id: "legacy-card", mode: "FCL", carrier: "Rate card", origin: { unlocode: "NLRTM" }, destination: { unlocode: "USNYC" },
      equipment: "45G1", priority: 0, price_kind: "SELL", source_ref: "rate_cards:FCL:NLRTM-USNYC:2026-10-v1:40HC",
      charges: [
        { id: "BASE_40HC", code: "BASE_40HC", description: "Base freight", category: "FREIGHT", basis: "PER_CONTAINER", rate: "2550", currency: "EUR" },
        charge("S1", "BAF", "320"), charge("S2", "THC_RTM", "225"), charge("S3", "THC_NYC", "290"), charge("S4", "ISPS", "25"),
        charge("F1", "DOC", "65", "PER_SHIPMENT"), charge("F2", "EXPORT_CUSTOMS", "45", "PER_SHIPMENT"),
      ],
    }],
  });
  if (!r.ok) throw new Error(r.errors.join());
  return r.tariff;
})();
const legacyRequest: ShipmentRequest = {
  ...request,
  origin: { raw: "Rotterdam", unlocode: "NLRTM", iata: null, country: "NL", postcode: null },
  destination: { raw: "New York", unlocode: "USNYC", iata: null, country: "US", postcode: null },
  cargo: { ...request.cargo, containers: [{ type_raw: "40HC", qty: 2 }], dangerous_goods: false, temperature_controlled: false },
};
const legacyCtx: PricingContext = { as_of: "2026-06-01", quote_currency: "EUR", max_options: 3, quote_validity_days: 14, fx: null, margin_rules: [], port_groups: {} };
const legacyResult = price({ mode: "FCL", origin: "NLRTM", destination: "USNYC", cargo: normalizeCargo(legacyRequest.cargo), ready_date: null }, [legacyTariff], legacyCtx);
const renderLegacy = (language: DraftChoice["language"] = "en") => {
  if (legacyResult.kind !== "priced") throw new Error("legacy card not priced");
  return renderQuoteEmail({ choice: { ...choice, language }, tenant: { ...tenant, terms_ref: null }, request: legacyRequest, result: legacyResult });
};

describe("P1a close-out D3 — one presentation source for the email and the dashboard view", () => {
  it("the email states the shared helper's text verbatim: line labels, quantities and assumption lines", () => {
    if (legacyResult.kind !== "priced") throw new Error("not priced");
    const { body } = renderLegacy();
    const leg = legacyResult.candidates[0]!.legs[0]!;
    for (const l of leg.lines) expect(body).toContain(`  - ${chargeLabel(l, "en", leg)} (${lineQuantityText(l, "en", "en-GB")}): `);
    expect(body).toContain(assumptionLines("en", legacyRequest).map((a) => `• ${a}`).join("\n"));
  });

  it("legacy port-coded THC lines read as origin / destination handling (THC_RTM ⊂ NLRTM, THC_NYC ⊂ USNYC)", () => {
    const { body } = renderLegacy();
    expect(body).toContain("  - Origin terminal handling (2 × 40' high cube): EUR 450.00");
    expect(body).toContain("  - Destination terminal handling (2 × 40' high cube): EUR 580.00");
    expect(body).not.toContain("  - Terminal handling");
    expect(renderLegacy("de").body).toContain("Terminal Handling Abgang");
  });

  it("THC codes: a token equal to a lane port (LOCODE or its location part) picks the side; else neutral", () => {
    const rtmNyc = { origin: "NLRTM", destination: "USNYC" };
    expect(chargeKey("THC_RTM", rtmNyc)).toBe("ch_THC_O");
    expect(chargeKey("thc rtm", rtmNyc)).toBe("ch_THC_O");
    expect(chargeKey("THC_USNYC", rtmNyc)).toBe("ch_THC_D");
    expect(chargeKey("THC_RTM_BARGE", { origin: "NLRTM", destination: "DEDUI" })).toBe("ch_THC_O");
    expect(chargeKey("THC_DUI", { origin: "NLRTM", destination: "DEDUI" })).toBe("ch_THC_D");
    for (const neutral of ["THC", "THC_XYZ", "THC_NL", "THC_RTM_NYC"]) expect(chargeKey(neutral, rtmNyc)).toBe("ch_THC");
    expect(chargeKey("THC_RTM")).toBe("ch_THC"); // no lane known: neutral
    expect(chargeKey("THC_O", rtmNyc)).toBe("ch_THC_O");
  });
});

describe("P1a close-out D3 — LCL figures are rounded for display only", () => {
  const lclTariff = (() => {
    const c = (id: string, code: string, basis: "PER_WM" | "PER_CBM" | "PER_TON", rate: string) =>
      ({ id, code, description: code, category: "FREIGHT", basis, rate, currency: "EUR" }) as const;
    const r = loadTariff({
      id: "LCL1", tenant_id: "linkport", version: "v1", source: { kind: "mock", ref: "x" }, valid_from: "2026-10-01", valid_to: "2026-12-31", port_groups: {},
      lines: [{
        id: "LCL1:1", offer_id: "O", mode: "LCL", carrier: "Northwind Lines", origin: { unlocode: "CNSHA" }, destination: { unlocode: "NLRTM" },
        priority: 0, price_kind: "SELL", source_ref: "x!2",
        charges: [c("OF", "OF", "PER_WM", "30"), c("CFS", "CFS", "PER_CBM", "10"), c("LSS", "LSS", "PER_TON", "20")],
      }],
    });
    if (!r.ok) throw new Error(r.errors.join());
    return r.tariff;
  })();
  const lclRequest: ShipmentRequest = {
    ...request, mode: "LCL",
    cargo: { ...request.cargo, containers: [], stated_total_weight: { value: "1995.806", unit: "kg" }, stated_total_volume: { value: "5.097032", unit: "cbm" }, dangerous_goods: false, temperature_controlled: false },
  };
  const lcl = price({ mode: "LCL", origin: "CNSHA", destination: "NLRTM", cargo: normalizeCargo(lclRequest.cargo), ready_date: null }, [lclTariff], { ...legacyCtx, as_of: "2026-10-21" });
  const renderLcl = (language: DraftChoice["language"]) => {
    if (lcl.kind !== "priced") throw new Error(`LCL not priced: ${JSON.stringify(lcl)}`);
    return renderQuoteEmail({ choice: { ...choice, language }, tenant, request: lclRequest, result: lcl }).body;
  };

  it("cargo shows whole kg and m³ to 3 dp, locale-formatted; line quantities to 3 dp", () => {
    const en = renderLcl("en");
    expect(en).toContain("Cargo: 1,996 kg / 5.097 m³ (5.098 W/M)");
    expect(en).toContain("  - Ocean freight (5.098 W/M): EUR 152.94");
    expect(en).toContain("  - CFS handling (5.097 m³): EUR 50.97");
    expect(en).toContain("  - Low-sulphur surcharge (1.996 t): EUR 39.92");
    expect(en).not.toContain("1.995806");
    expect(en).not.toContain("5.097032");
    expect(renderLcl("de")).toContain("1.996 kg / 5,097 m³ (5,098 W/M)");
  });

  it("pricing keeps the exact quantities (display rounding never reaches a price)", () => {
    if (lcl.kind !== "priced") throw new Error("not priced");
    const leg = lcl.candidates[0]!.legs[0]!;
    expect(leg.quantities.weight_tonnes!.toString()).toBe("1.995806");
    expect(leg.quantities.volume_cbm!.toString()).toBe("5.097032");
    expect(leg.quantities.revenue_tons!.toString()).toBe("5.098");
    expect(leg.lines.map((l) => `${l.code}:${l.qty.toString()}:${l.sell.minor}`)).toEqual(["OF:5.098:15294", "CFS:5.097032:5097", "LSS:1.995806:3992"]);
  });

  it.each([
    ["0.4", "0.4 kg"],
    ["0.45", "0.5 kg"],
    ["0.04", "0.04 kg"], // one decimal would still read 0: grams
    ["0.96", "1 kg"],
    ["1.4", "1 kg"],
  ])("review R3 LOW 10: a light LCL weight (%s kg) never reads '0 kg' — one decimal below 1 kg → %s", (kg, shown) => {
    const t = Dec.parse(kg).mul(Dec.parse("0.001"));
    const q = { containers: {}, teu: Dec.ZERO, weight_tonnes: t, volume_cbm: Dec.parse("0.002"), revenue_tons: Dec.parse("0.002") };
    expect(cargoText(q, "en-GB")).toBe(`${shown} / 0.002 m³ (0.002 W/M)`);
  });
});

describe("P1a close-out A8 — the incoterm can say more than the priced service", () => {
  const SCOPE_KEYS = ["incoterm_scope_origin", "incoterm_scope_delivery", "incoterm_scope_delivery_duties", "incoterm_scope_carriage", "incoterm_insurance"];

  it("mapping table: E/FCA need pre-carriage, D-terms need delivery (DDP also duties), CPT/CIP on-carriage, CIF/CIP insurance (review R3)", () => {
    const table = Object.fromEntries(IncotermSchema.options.map((t) => [t, incotermScopeKeys(t, "PORT_TO_PORT")]));
    expect(table).toEqual({
      EXW: ["incoterm_scope_origin"], FCA: ["incoterm_scope_origin"],
      FAS: [], FOB: [], CFR: [], CIF: ["incoterm_insurance"],
      CPT: ["incoterm_scope_carriage"], CIP: ["incoterm_scope_carriage", "incoterm_insurance"],
      DAP: ["incoterm_scope_delivery"], DPU: ["incoterm_scope_delivery"], DDP: ["incoterm_scope_delivery_duties"],
    });
    expect(incotermScopeKeys(null, "PORT_TO_PORT")).toEqual([]);
  });

  it("review R3 LOW 8: a service the gate does not price yet gets no scope line (every sentence says port-to-port)", () => {
    for (const service of ["PORT_TO_DOOR", "DOOR_TO_PORT", "DOOR_TO_DOOR", "UNKNOWN"] as const) {
      for (const t of IncotermSchema.options) expect(incotermScopeKeys(t, service), `${t} ${service}`).toEqual([]);
    }
  });

  it("every locale has the fixed sentences, naming the incoterm", () => {
    for (const language of LANGUAGES) {
      for (const k of SCOPE_KEYS) {
        expect(PHRASES[language][k], `${language} ${k}`).toBeTruthy();
        expect(PHRASES[language][k]).toContain("{incoterm}");
      }
    }
  });

  it("a D-term, E/FCA, CPT/CIP or CIF on a port-to-port quote adds the fixed scope lines in each locale; port terms add none", () => {
    if (legacyResult.kind !== "priced") throw new Error("not priced");
    const renderWith = (incoterm: ShipmentRequest["incoterm"], language: DraftChoice["language"]) =>
      renderQuoteEmail({ choice: { ...choice, language }, tenant, request: { ...legacyRequest, incoterm }, result: legacyResult }).body;
    const cases = [
      ["DDP", ["incoterm_scope_delivery_duties"]], ["DAP", ["incoterm_scope_delivery"]], ["DPU", ["incoterm_scope_delivery"]],
      ["EXW", ["incoterm_scope_origin"]], ["FCA", ["incoterm_scope_origin"]],
      ["CPT", ["incoterm_scope_carriage"]], ["CIP", ["incoterm_scope_carriage", "incoterm_insurance"]], ["CIF", ["incoterm_insurance"]],
    ] as const;
    for (const language of LANGUAGES) {
      for (const [incoterm, keys] of cases) {
        const body = renderWith(incoterm, language);
        const lines = keys.map((key) => `• ${PHRASES[language][key]!.replace("{incoterm}", incoterm)}`);
        for (const line of lines) expect(body, `${language} ${incoterm}`).toContain(line);
        // stated right after the port-to-port assumption, before the trading terms
        expect(body).toContain(`• ${PHRASES[language].assume_port}\n${lines.join("\n")}`);
      }
      for (const incoterm of ["FOB", "CFR", "FAS", null] as const) {
        const body = renderWith(incoterm, language);
        for (const k of SCOPE_KEYS) expect(body, `${language} ${incoterm} ${k}`).not.toContain(PHRASES[language][k]!.split("{incoterm}")[0]!);
      }
    }
  });

  it("the scope line is one of the quote's assumptions, so the dashboard view shows it too", () => {
    expect(assumptionLines("en", { ...legacyRequest, incoterm: "DDP" })).toContain(PHRASES.en.incoterm_scope_delivery_duties!.replace("{incoterm}", "DDP"));
    expect(assumptionLines("en", { ...legacyRequest, incoterm: "FOB" })).toHaveLength(1);
  });
});
