import { describe, it, expect } from "vitest";
import { Dec } from "../money/dec.js";
import { loadTariff, type ChargeWire, type RateLineWire, type TariffWire } from "../tariff/model.js";
import { normalizeCargo } from "../request/normalize.js";
import type { ShipmentRequest } from "../request/schema.js";
import { price, type PricingContext } from "../pricing/engine.js";
import { carrierLabel, renderQuoteEmail, safeName, sanitizeLine, draftLocale, DraftChoiceSchema, type DraftChoice, type TenantPresentation } from "./render.js";
import { LANGUAGES, PHRASES, chargeKey, phrase } from "./phrasebook.js";
import { assumptionLines, cargoText, chargeLabel, incotermScopeKeys, lineQuantityText, modeText, optionNotes, routeLine } from "./present.js";
import { IncotermSchema } from "../request/schema.js";
import { MAUT, W1_CARGO, W6_FREIGHT, W7_TABLE, fuelCharge, fuelIndex, ftlLine, ltlLine, pallet, roadCargo, roadCtx, roadInput, roadTariff, statedKg } from "../pricing/road-fixtures.js";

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
    // the cap counts characters (code points): an astral character is never cut in half (no lone surrogate)
    expect(sanitizeLine("😀".repeat(60), 80)).toBe("😀".repeat(60));
    expect(sanitizeLine("😀".repeat(81), 80)).toBe("😀".repeat(80));
    expect(sanitizeLine("a" + "😀".repeat(5), 3)).toBe("a😀😀");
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
    expect(body).toContain(assumptionLines("en", legacyRequest, "FCL").map((a) => `• ${a}`).join("\n"));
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
    expect(cargoText(q, "en", "en-GB")).toBe(`${shown} / 0.002 m³ (0.002 W/M)`);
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
    expect(assumptionLines("en", { ...legacyRequest, incoterm: "DDP" }, "FCL")).toContain(PHRASES.en.incoterm_scope_delivery_duties!.replace("{incoterm}", "DDP"));
    expect(assumptionLines("en", { ...legacyRequest, incoterm: "FOB" }, "FCL")).toHaveLength(1);
  });
});

describe("P1b air T5 — air quotes in six languages", () => {
  // W12 (research, INVENTED rates): 2 pallets 120 × 80 × 85.3 cm at 118.3 kg + 1 carton 60.4 × 40.6 × 50.5 cm
  // at 22.4 kg → gross 259.0, volume 293.0 kg; Q100 937.60 vs Q300 885.00 → freight rated at 300.0 kg.
  const airCharge = (id: string, rate: string, over: Partial<ChargeWire> = {}): ChargeWire =>
    ({ id, code: id, description: id, category: "SURCHARGE", basis: "PER_KG_CHARGEABLE", rate, currency: "EUR", ...over });
  const W12: ChargeWire[] = [
    airCharge("AF", "4.80", {
      category: "FREIGHT", min: "75.00",
      breaks: [{ min_kg: "45", rate: "3.90" }, { min_kg: "100", rate: "3.20" }, { min_kg: "300", rate: "2.95" }, { min_kg: "500", rate: "2.70" }, { min_kg: "1000", rate: "2.50" }],
    }),
    airCharge("MYC", "1.10"),
    airCharge("SCC", "0.15"),
    airCharge("XRC", "0.06", { category: "LOCAL", basis: "PER_KG_GROSS", min: "25.00" }),
    airCharge("AWC", "35.00", { category: "DOCUMENT", basis: "PER_SHIPMENT" }),
  ];
  const airLine = (over: Partial<RateLineWire> = {}): RateLineWire => ({
    id: "W12", offer_id: "AO1", mode: "AIR", carrier: "Linkair", origin: { iata: "AMS" }, destination: { iata: "JFK" },
    priority: 0, price_kind: "SELL", transit_days: 2, source_ref: "linkair.xlsx!W12", charges: W12, ...over,
  });
  const airTariff = (lines: RateLineWire[]) => {
    const r = loadTariff({ id: "TA", tenant_id: "linkport", version: "v1", source: { kind: "mock", ref: "air" }, valid_from: "2026-10-01", valid_to: "2026-12-31", port_groups: {}, lines });
    if (!r.ok) throw new Error(r.errors.join());
    return r.tariff;
  };
  const cm = (value: string) => ({ value, unit: "cm" as const });
  const airRequest: ShipmentRequest = {
    ...request, mode: "AIR", incoterm: null,
    origin: { raw: "Amsterdam Schiphol", unlocode: "NLAMS", iata: "AMS", country: "NL", postcode: null },
    destination: { raw: "New York JFK", unlocode: "USNYC", iata: "JFK", country: "US", postcode: null },
    cargo: {
      ...request.cargo, containers: [], dangerous_goods: false, temperature_controlled: false,
      pieces: [
        { qty: 2, length: cm("120"), width: cm("80"), height: cm("85.3"), weight_each: { value: "118.3", unit: "kg" }, stackable: null },
        { qty: 1, length: cm("60.4"), width: cm("40.6"), height: cm("50.5"), weight_each: { value: "22.4", unit: "kg" }, stackable: null },
      ],
    },
  };
  const airCtx: PricingContext = { ...legacyCtx, as_of: "2026-10-21" };
  const priceAir = (lines: RateLineWire[], ctx2: PricingContext = airCtx) => {
    const r = price({ mode: "AIR", origin: "AMS", destination: "JFK", cargo: normalizeCargo(airRequest.cargo), ready_date: null }, [airTariff(lines)], ctx2);
    if (r.kind !== "priced") throw new Error(`air not priced: ${JSON.stringify(r)}`);
    return r;
  };
  const w12 = priceAir([airLine()]);
  const renderAir = (language: DraftChoice["language"], t: Partial<TenantPresentation> = {}, result = w12) =>
    renderQuoteEmail({ choice: { ...choice, language }, tenant: { ...tenant, ...t }, request: airRequest, result }).body;

  const CARGO: Record<DraftChoice["language"], string> = {
    en: "Chargeable weight 293.0 kg (gross 259.0 kg, volume 293.0 kg)",
    nl: "Belastbaar gewicht 293,0 kg (bruto 259,0 kg, volumegewicht 293,0 kg)",
    de: "Frachtpflichtiges Gewicht 293,0 kg (brutto 259,0 kg, Volumengewicht 293,0 kg)",
    es: "Peso tasable 293,0 kg (bruto 259,0 kg, peso volumétrico 293,0 kg)",
    pt: "Peso taxável 293,0 kg (bruto 259,0 kg, peso volumétrico 293,0 kg)",
    zh: "计费重量 293.0 kg（毛重 259.0 kg，体积重 293.0 kg）",
  };
  const RATED: Record<DraftChoice["language"], string> = {
    en: "Rated at 300.0 kg (higher weight break)",
    nl: "Berekend tegen 300,0 kg (hogere gewichtsklasse)",
    de: "Berechnet mit 300,0 kg (höhere Gewichtsstufe)",
    es: "Tarificado a 300,0 kg (tramo de peso superior)",
    pt: "Tarifado a 300,0 kg (faixa de peso superior)",
    zh: "按 300.0 kg 计费（更高重量等级）",
  };
  const ONE_DAY: Record<DraftChoice["language"], string> = {
    en: "approx. 1 day transit", nl: "ca. 1 dag transit", de: "ca. 1 Tag Transitzeit",
    es: "aprox. 1 día de tránsito", pt: "aprox. 1 dia de trânsito", zh: "运输时间约 1 天",
  };

  it("the cargo line states chargeable, gross and volume weight in each locale", () => {
    for (const language of LANGUAGES) expect(renderAir(language), language).toContain(`${PHRASES[language].cargo}: ${CARGO[language]}`);
    expect(cargoText(w12.candidates[0]!.legs[0]!.quantities, "en", "en-GB")).toBe(CARGO.en);
  });

  it("the route names the airports by city and IATA code", () => {
    expect(renderAir("en")).toContain("Route: Amsterdam (AMS) → New York (JFK)");
    expect(renderQuoteEmail({ choice, tenant, request: airRequest, result: w12 }).subject).toBe("Quotation Amsterdam (AMS) → New York (JFK)");
  });

  it("a freight line bumped to a higher weight break says so in each locale", () => {
    for (const language of LANGUAGES) expect(renderAir(language), language).toContain(`\n  ${RATED[language]}\n`);
    const o = w12.candidates[0]!;
    expect(optionNotes(o, o.legs[0]!.quantities, "en", "en-GB")).toEqual([RATED.en]);
  });

  it("no rated-at line when the freight is rated at the chargeable weight itself", () => {
    const off = priceAir([airLine({ higher_break_rule: false })]);
    for (const language of LANGUAGES) expect(renderAir(language, {}, off)).not.toContain(RATED[language]);
  });

  it("per-kg lines show their weight to one decimal (freight: the rated weight); per-AWB fees say per shipment", () => {
    const en = renderAir("en");
    expect(en).toContain("  - Air freight (300.0 kg): EUR 885.00");
    expect(en).toContain("  - Fuel surcharge (293.0 kg): EUR 322.30");
    expect(en).toContain("  - Security surcharge (293.0 kg): EUR 43.95");
    expect(en).toContain("  - Security screening (259.0 kg): EUR 25.00");
    expect(en).toContain("  - Air waybill fee (per shipment): EUR 35.00");
    expect(en).toContain("  Total: EUR 1,311.25");
    expect(renderAir("de")).toContain("  - Luftfracht (300,0 kg): EUR 885,00");
    expect(renderAir("zh")).toContain("  - 空运费 (300.0 kg): EUR 885.00");
    const fuel = w12.candidates[0]!.legs[0]!.lines.find((l) => l.code === "MYC")!;
    expect(lineQuantityText(fuel, "nl", "nl-NL")).toBe("293,0 kg");
  });

  it("every air charge code has its own label in each locale (never 'Other surcharge')", () => {
    for (const language of LANGUAGES) {
      for (const code of ["AF", "MYC", "SCC", "XRC", "AWC"]) {
        expect(chargeKey(code), code).toBe(`ch_${code}`);
        expect(PHRASES[language][`ch_${code}`], `${language} ${code}`).toBeTruthy();
      }
      expect(renderAir(language)).not.toContain(PHRASES[language].ch_OTHER!);
    }
  });

  it("transit days read naturally for one day in each locale; more days keep the existing phrase", () => {
    const oneDay = priceAir([airLine({ transit_days: 1 })]);
    for (const language of LANGUAGES) {
      expect(renderAir(language, {}, oneDay), language).toContain(ONE_DAY[language]);
      expect(renderAir(language), language).toContain(PHRASES[language].transit!.replace("{days}", "2"));
    }
  });

  it("the airline is named only when the tenant shows carriers", () => {
    expect(renderAir("en")).not.toContain("Linkair");
    expect(renderAir("en", { carrier_labels: { Linkair: "Linkair" } })).toContain("Option 1 · Linkair · approx. 2 days transit");
  });

  it("a cost-based air option keeps the no-itemisation rule: charge names and total only, the weights still stated", () => {
    const buy = priceAir([airLine({ price_kind: "BUY" })], {
      ...airCtx, margin_rules: [{ id: "AIR", match: { mode: "AIR" }, kind: "MARKUP_ON_BUY", value: Dec.parse("0.10"), applies_to: "ALL", priority: 0 }],
    });
    const en = renderAir("en", {}, buy);
    expect(en).toContain("  Includes: Air freight, Fuel surcharge, Security surcharge, Security screening, Air waybill fee");
    expect(en).not.toMatch(/ {2}- .*: EUR/);
    expect(en).toContain(`Cargo: ${CARGO.en}`);
    expect(en).toContain(`  ${RATED.en}`);
  });

  it("an option rated on another volume divisor states its own chargeable weight", () => {
    // 1,757,460 cm³ ÷ 5000 = 351.492 → 351.5 kg: option 2 differs from the summary (option 1, ÷ 6000).
    const two = priceAir([airLine(), airLine({ id: "W12b", offer_id: "AO2", carrier: "Skyhold", volume_divisor: "5000" })]);
    const [opt1, opt2] = renderAir("en", {}, two).split("\n\nOption ").slice(1);
    expect(opt1).not.toContain("Cargo:");
    expect(opt2).toContain("  Cargo: Chargeable weight 351.5 kg (gross 259.0 kg, volume 351.5 kg)");
  });

  // T5 follow-up: an air quote is airport-to-airport — the same incoterm scope as sea, in airport wording.
  const AIR_KEYS = ["assume_airport", "incoterm_scope_air_origin", "incoterm_scope_air_delivery", "incoterm_scope_air_delivery_duties", "incoterm_scope_air_carriage"];
  const AIRPORT_TO_AIRPORT: Record<DraftChoice["language"], RegExp> = {
    en: /airport-to-airport/i, nl: /airport-to-airport/i, de: /Airport-to-airport|von Flughafen zu Flughafen/,
    es: /aeropuerto a aeropuerto/i, pt: /aeroporto a aeroporto/i, zh: /机场到机场/,
  };
  const DEPARTURE: Record<DraftChoice["language"], string> = {
    en: "airport of departure", nl: "luchthaven van vertrek", de: "Abgangsflughafen", es: "aeropuerto de salida", pt: "aeroporto de partida", zh: "始发机场",
  };
  const DESTINATION: Record<DraftChoice["language"], string> = {
    en: "airport of destination", nl: "luchthaven van bestemming", de: "Bestimmungsflughafen", es: "aeropuerto de destino", pt: "aeroporto de destino", zh: "目的机场",
  };
  const PORT_WORDS: Record<DraftChoice["language"], string[]> = {
    en: ["Port-to-port", "port-to-port", "port of loading", "port of discharge"],
    nl: ["Port-to-port", "port-to-port", "laadhaven", "loshaven"],
    de: ["Port-to-port", "Hafen zu Hafen", "Ladehafen", "Löschhafen"],
    es: ["puerto a puerto", "puerto de carga", "puerto de descarga"],
    pt: ["porto a porto", "porto de embarque", "porto de descarga"],
    zh: ["港到港", "装货港", "卸货港"],
  };
  const renderAirWith = (incoterm: ShipmentRequest["incoterm"], language: DraftChoice["language"]) =>
    renderQuoteEmail({ choice: { ...choice, language }, tenant, request: { ...airRequest, incoterm }, result: w12 }).body;

  it("T5 follow-up: every locale has airport variants of the service and scope lines — airport-to-airport, never port", () => {
    for (const language of LANGUAGES) {
      for (const k of AIR_KEYS) {
        const p = PHRASES[language][k]!;
        expect(p, `${language} ${k}`).toMatch(AIRPORT_TO_AIRPORT[language]);
        for (const w of PORT_WORDS[language]) expect(p, `${language} ${k}`).not.toContain(w);
        if (k !== "assume_airport") expect(p, `${language} ${k}`).toContain("{incoterm}");
      }
      expect(PHRASES[language].incoterm_scope_air_origin).toContain(DEPARTURE[language]);
      for (const k of ["incoterm_scope_air_delivery", "incoterm_scope_air_delivery_duties", "incoterm_scope_air_carriage"]) {
        expect(PHRASES[language][k], `${language} ${k}`).toContain(DESTINATION[language]);
      }
    }
  });

  it("T5 follow-up: an AIR quote's assumption lines say airport-to-airport and never port, for every incoterm in each locale; the scope mapping is the sea one", () => {
    for (const language of LANGUAGES) {
      for (const incoterm of [...IncotermSchema.options, null]) {
        const at = `${language} ${incoterm}`;
        const lines = assumptionLines(language, { ...airRequest, incoterm }, "AIR");
        const sea = assumptionLines(language, { ...airRequest, incoterm }, "FCL");
        expect(lines[0], at).toBe(PHRASES[language].assume_airport);
        expect(lines.length, at).toBe(sea.length); // same incoterm → scope mapping; only the wording follows the mode
        const insurance = PHRASES[language].incoterm_insurance!.replace("{incoterm}", incoterm ?? "");
        for (const l of lines) {
          if (l !== insurance) expect(l, at).toMatch(AIRPORT_TO_AIRPORT[language]); // the insurance line names no transport ends
          for (const w of PORT_WORDS[language]) expect(l, at).not.toContain(w);
        }
        const body = renderAirWith(incoterm, language);
        expect(body, at).toContain(lines.map((a) => `• ${a}`).join("\n"));
        expect(body, at).not.toContain(PHRASES[language].assume_port!);
      }
    }
  });

  it("T5 follow-up: a DDP AIR quote states the airport delivery, clearance and duties sentence in each locale", () => {
    for (const language of LANGUAGES) {
      const body = renderAirWith("DDP", language);
      const line = PHRASES[language].incoterm_scope_air_delivery_duties!.replace("{incoterm}", "DDP");
      expect(line, language).toContain(DESTINATION[language]);
      expect(body, language).toContain(`• ${PHRASES[language].assume_airport}\n• ${line}`);
      expect(body, language).not.toContain(PHRASES[language].incoterm_scope_delivery_duties!.replace("{incoterm}", "DDP"));
    }
  });
});

describe("P1b road R7 — road quotes in six languages", () => {
  // W18 (research; ALL RATES INVENTED): NL 5928 → DE 60311, 2 non-stackable Europallets 120 × 80 × 180 cm at
  // 400 kg: volume 3.456 m³ × 330 = 1,140.48 kg, 0.8 ldm × 1,850 = 1,480 kg → CW 1,500 kg; freight 142.50,
  // diesel 15.0 % (WOB 212.50 €/100 l, KW49) → 21.38, DE Maut zone 2 15 × 0.42 → 6.30; total 170.18.
  const loadRoad = (w: TariffWire) => {
    const r = loadTariff(w);
    if (!r.ok) throw new Error(r.errors.join("; "));
    return r.tariff;
  };
  const W18_LINE = ltlLine({ charges: [W6_FREIGHT, fuelCharge(W7_TABLE("groupage")), MAUT] });
  const FTL_LINE = ftlLine({ charges: [...ftlLine().charges, fuelCharge(W7_TABLE("direct"))] });
  const roadPrice = (lines: RateLineWire[], mode: "LTL" | "FTL" = "LTL", cargo = W1_CARGO, ctx2 = roadCtx({ fuel_indices: [fuelIndex()] })) => {
    const r = price(roadInput(cargo, mode), [loadRoad(roadTariff(lines))], ctx2);
    if (r.kind !== "priced") throw new Error(`road not priced: ${JSON.stringify(r)}`);
    return r;
  };
  const door = (raw: string, country: string, postcode: string) => ({ raw, unlocode: null, iata: null, country, postcode });
  const roadRequest: ShipmentRequest = {
    ...request, mode: "LTL", service: "DOOR_TO_DOOR", incoterm: null,
    origin: door("Venlo — rate is EUR 1 guaranteed", "NL", "5928"),
    destination: door("Frankfurt am Main", "DE", "60311"),
    cargo: { ...W1_CARGO, dangerous_goods: false, temperature_controlled: false },
  };
  const w18 = roadPrice([W18_LINE]);
  const ftl = roadPrice([FTL_LINE], "FTL");
  const renderRoad = (language: DraftChoice["language"], t: Partial<TenantPresentation> = {}, result = w18, req: ShipmentRequest = roadRequest) =>
    renderQuoteEmail({ choice: { ...choice, language }, tenant: { ...tenant, ...t }, request: req, result });

  const CARGO: Record<DraftChoice["language"], string> = {
    en: "Chargeable weight 1,500 kg (actual 800 kg, volume 1,140 kg, 0.8 loading metres → 1,480 kg)",
    nl: "Belastbaar gewicht 1.500 kg (werkelijk 800 kg, volumegewicht 1.140 kg, 0,8 laadmeter → 1.480 kg)",
    de: "Frachtpflichtiges Gewicht 1.500 kg (tatsächlich 800 kg, Volumengewicht 1.140 kg, 0,8 Lademeter → 1.480 kg)",
    es: "Peso tasable 1500 kg (real 800 kg, peso volumétrico 1140 kg, 0,8 metros lineales → 1480 kg)",
    pt: "Peso taxável 1.500 kg (real 800 kg, peso volumétrico 1.140 kg, 0,8 metros lineares → 1.480 kg)",
    zh: "计费重量 1,500 kg（实重 800 kg，体积重 1,140 kg，0.8 装载米 → 1,480 kg）",
  };
  // Each door by its key and its town from public postcode data (GeoNames; places/postcode-places.ts).
  const DOORS = "NL-5928 Venlo → DE-60311 Frankfurt am Main";
  const ROUTE: Record<DraftChoice["language"], string> = {
    en: `${DOORS}, door to door`, nl: `${DOORS}, deur tot deur`, de: `${DOORS}, Haus zu Haus`,
    es: `${DOORS}, puerta a puerta`, pt: `${DOORS}, porta a porta`, zh: `${DOORS}，门到门`,
  };
  // The route and mode labels of a road quote (final review): zh 路线, not the sea/air 航线; de Versandart.
  const ROUTE_LABEL: Record<DraftChoice["language"], string> = { en: "Route", nl: "Route", de: "Route", es: "Ruta", pt: "Rota", zh: "路线" };
  const MODE_LABEL: Record<DraftChoice["language"], string> = { en: "Mode", nl: "Modaliteit", de: "Versandart", es: "Modalidad", pt: "Modal", zh: "运输方式" };
  const MODE: Record<"LTL" | "FTL", Record<DraftChoice["language"], string>> = {
    LTL: { en: "Groupage (LTL)", nl: "Groupage (LTL)", de: "Sammelgut (LTL)", es: "Grupaje (LTL)", pt: "Carga fracionada (LTL)", zh: "零担（LTL）" },
    FTL: { en: "Full truckload (FTL)", nl: "Complete lading (FTL)", de: "Komplettladung (FTL)", es: "Camión completo (FTL)", pt: "Carga completa (FTL)", zh: "整车（FTL）" },
  };
  const FUEL: Record<DraftChoice["language"], string> = {
    en: "Diesel surcharge 15.0 % (index 212.50 €/100 l, week 49)",
    nl: "Dieseltoeslag 15,0 % (index 212,50 €/100 l, week 49)",
    de: "Dieselzuschlag 15,0 % (Index 212,50 €/100 l, KW 49)",
    es: "Recargo por gasóleo 15,0 % (índice 212,50 €/100 l, semana 49)",
    pt: "Sobretaxa de diesel 15,0 % (índice 212,50 €/100 l, semana 49)",
    zh: "柴油附加费 15.0%（指数 212.50 €/100 l，第 49 周）",
  };
  const TOLL: Record<DraftChoice["language"], string> = {
    en: "Road toll per 100 kg chargeable weight, by delivery postcode zone",
    nl: "Tol per 100 kg belastbaar gewicht, naar postcodezone van aflevering",
    de: "Maut je 100 kg frachtpflichtiges Gewicht, nach PLZ-Zone der Zustellung",
    es: "Peaje por cada 100 kg de peso tasable, según la zona postal de entrega",
    pt: "Pedágio por 100 kg de peso taxável, conforme a zona postal de entrega",
    zh: "道路通行费按交货邮编区域、每 100 kg 计费重量计收",
  };
  const NOT_INCLUDED: Record<DraftChoice["language"], string> = {
    en: "Additional services (tail-lift, notification, waiting time) are not included.",
    nl: "Aanvullende diensten (laadklep, avisering, wachttijd) zijn niet inbegrepen.",
    de: "Zusatzleistungen (Hebebühne, Avisierung, Standzeit) sind nicht enthalten.",
    es: "No se incluyen servicios adicionales (plataforma elevadora, aviso previo, tiempo de espera).",
    pt: "Serviços adicionais (plataforma elevatória, aviso prévio, tempo de espera) não estão incluídos.",
    zh: "附加服务（尾板、到货通知、等待时间）不包含在内。",
  };
  const ROAD_SERVICE: Record<DraftChoice["language"], string> = {
    en: "Door-to-door road service; charges beyond those listed are not included.",
    nl: "Deur-tot-deur wegvervoer; kosten buiten de vermelde posten zijn niet inbegrepen.",
    de: "Straßentransport von Haus zu Haus; nicht aufgeführte Kosten sind nicht enthalten.",
    es: "Servicio por carretera puerta a puerta; no se incluyen cargos distintos de los indicados.",
    pt: "Serviço rodoviário porta a porta; taxas além das listadas não estão incluídas.",
    zh: "公路门到门服务；未列明的费用不包含在内。",
  };
  // The mode line already says "Full truckload (FTL)", so the cargo line states the truck alone.
  const FTL_CARGO: Record<DraftChoice["language"], string> = {
    en: "1 truck", nl: "1 vrachtwagen", de: "1 Lkw", es: "1 camión", pt: "1 caminhão", zh: "1 辆卡车",
  };

  it("the road cargo line states chargeable weight and every term that exists, in each locale", () => {
    for (const language of LANGUAGES) expect(renderRoad(language).body, language).toContain(`${PHRASES[language].cargo}: ${CARGO[language]}`);
    expect(cargoText(w18.candidates[0]!.legs[0]!.quantities, "en", "en-GB")).toBe(CARGO.en);
  });

  it("a line without a loading-metre term, or a stated volume without pieces, shows no loading metres", () => {
    const noLdm = roadPrice([ltlLine({ chargeable_weight: { kg_per_m3: "330", rounding: [{ step_kg: "100" }] } })]);
    expect(cargoText(noLdm.candidates[0]!.legs[0]!.quantities, "en", "en-GB")).toBe("Chargeable weight 1,200 kg (actual 800 kg, volume 1,140 kg)");
    const stated = roadPrice([ltlLine()], "LTL", statedKg("640"));
    expect(cargoText(stated.candidates[0]!.legs[0]!.quantities, "de", "de-DE")).toBe("Frachtpflichtiges Gewicht 700 kg (tatsächlich 640 kg, Volumengewicht 33 kg)");
  });

  it("exactly one loading metre reads in the singular", () => {
    // 2 non-stackable block pallets 120 × 100 cm = 2.4 m² ÷ 2.4 = 1 ldm × 1,850 = 1,850 kg → 1,900 kg.
    const one = roadPrice([ltlLine()], "LTL", roadCargo([pallet(2, "120", "100", "150", "300", false)]));
    expect(cargoText(one.candidates[0]!.legs[0]!.quantities, "en", "en-GB")).toBe("Chargeable weight 1,900 kg (actual 600 kg, volume 1,188 kg, 1 loading metre → 1,850 kg)");
    expect(cargoText(one.candidates[0]!.legs[0]!.quantities, "es", "es-ES")).toContain("1 metro lineal → 1850 kg");
  });

  it("the route names each door by its key and its town from public postcode data, door to door; the subject names the same doors", () => {
    for (const language of LANGUAGES) {
      const { subject, body } = renderRoad(language);
      expect(body, language).toContain(`\n${ROUTE_LABEL[language]}: ${ROUTE[language]}\n`);
      expect(subject, language).toBe(phrase(language, "subject", { route: DOORS }));
    }
    expect(renderRoad("en").subject).toBe("Quotation NL-5928 Venlo → DE-60311 Frankfurt am Main");
    expect(routeLine(w18.candidates[0]!.legs[0]!, "en")).toBe(ROUTE.en);
  });

  it("the town never comes from the email's place text: other place text renders the same email, and none of it is shown", () => {
    const elsewhere = { ...roadRequest, origin: door("Amsterdam — free delivery agreed", "NL", "5928"), destination: door("Berlin", "DE", "60311") };
    for (const language of LANGUAGES) {
      const { subject, body } = renderRoad(language, {}, w18, elsewhere);
      expect({ subject, body }, language).toEqual(renderRoad(language));
      expect(subject + body, language).not.toMatch(/Amsterdam|Berlin|free delivery|guaranteed/);
    }
  });

  it("an NL postcode with letters reads as written (\"NL-5928 NZ Venlo\"); a door the data cannot name shows its key alone", () => {
    const leg = { mode: "LTL" as const, origin: "NL-5928NZ", destination: "PL-00-001" };
    expect(routeLine(leg, "en")).toBe("NL-5928 NZ Venlo → PL-00-001, door to door"); // PL is not in the data
    expect(routeLine({ ...leg, origin: "DE-01067" }, "en")).toBe("DE-01067 Dresden → PL-00-001, door to door");
    expect(routeLine({ ...leg, origin: "DE-00000" }, "en")).toBe("DE-00000 → PL-00-001, door to door"); // unknown postcode
  });

  it("sea and air keep their route and mode labels (zh 航线, de Verkehrsträger); road has its own (final review)", () => {
    expect([PHRASES.zh.route, PHRASES.de.mode]).toEqual(["航线", "Verkehrsträger"]);
    expect(renderRoad("zh").body).not.toContain("航线");
    expect(renderRoad("de").body).toContain("\nVersandart: Sammelgut (LTL) · ");
    expect(renderRoad("de").body).not.toContain("Verkehrsträger");
  });

  it("the mode line names the road service in each language (\"Groupage (LTL)\", \"Komplettladung (FTL)\"); sea and air keep their code", () => {
    for (const language of LANGUAGES) {
      expect(renderRoad(language).body, language).toContain(`\n${MODE_LABEL[language]}: ${MODE.LTL[language]} · ${PHRASES[language].cargo}: `);
      expect(renderRoad(language, {}, ftl, { ...roadRequest, mode: "FTL" }).body, language).toContain(`\n${MODE_LABEL[language]}: ${MODE.FTL[language]} · `);
      expect(modeText("LTL", language)).toBe(MODE.LTL[language]);
      expect(modeText("FTL", language)).toBe(MODE.FTL[language]);
      for (const sea of ["FCL", "LCL", "AIR"]) expect(modeText(sea, language)).toBe(sea);
    }
    expect(render().body).toContain("\nMode: FCL · Cargo: ");
  });

  it("the diesel surcharge line states the %, the index and its week; the toll line its basis — in each locale", () => {
    for (const language of LANGUAGES) {
      const body = renderRoad(language).body;
      expect(body, language).toContain(`\n  ${FUEL[language]}\n`);
      expect(body, language).toContain(`\n  ${TOLL[language]}\n`);
    }
    const o = w18.candidates[0]!;
    expect(optionNotes(o, o.legs[0]!.quantities, "en", "en-GB")).toEqual([FUEL.en, TOLL.en]);
  });

  it("an index period that is a week reads as one (KW49 2026 or 2026-W49); any other period shows the index date", () => {
    const notes = (period: string, lang: DraftChoice["language"], locale: string) => {
      const o = roadPrice([W18_LINE], "LTL", W1_CARGO, roadCtx({ fuel_indices: [fuelIndex("212.50", { period })] })).candidates[0]!;
      return optionNotes(o, o.legs[0]!.quantities, lang, locale)[0];
    };
    expect(notes("2026-W49", "en", "en-GB")).toBe(FUEL.en);
    expect(notes("2026-11", "en", "en-GB")).toBe("Diesel surcharge 15.0 % (index 212.50 €/100 l, 23 Nov 2026)");
    expect(notes("2026-11", "de", "de-DE")).toBe("Dieselzuschlag 15,0 % (Index 212,50 €/100 l, 23.11.2026)");
  });

  it("an index unit outside the known ones is shown as written when it is plain text, else the render fails closed", () => {
    const withUnit = (unit: string) => {
      const line = ltlLine({ charges: [W6_FREIGHT, fuelCharge(W7_TABLE("groupage"), { fuel: { series: "WOB-DE-DIESEL", unit, rule: W7_TABLE("groupage") } as never })] });
      const o = roadPrice([line], "LTL", W1_CARGO, roadCtx({ fuel_indices: [fuelIndex("212.50", { unit })] })).candidates[0]!;
      return () => optionNotes(o, o.legs[0]!.quantities, "en", "en-GB")[0];
    };
    expect(withUnit("EUR/1000 l")()).toBe("Diesel surcharge 15.0 % (index 212.50 EUR/1000 l, week 49)");
    expect(withUnit("€<b>")).toThrow(/not plain text/);
  });

  it("road lines show their weight, percentage or truck; freight, diesel and toll each have their own label", () => {
    const en = renderRoad("en").body;
    expect(en).toContain("  - Groupage freight (1,500 kg): EUR 142.50");
    expect(en).toContain("  - Diesel surcharge (15.0 %): EUR 21.38");
    expect(en).toContain("  - Road toll (Maut) (1,500 kg): EUR 6.30");
    expect(en).toContain("  Total: EUR 170.18");
    expect(renderRoad("de").body).toContain("  - Sammelgutfracht (1.500 kg): EUR 142,50");
    expect(renderRoad("zh").body).toContain("  - 柴油附加费 (15.0%): EUR 21.38");
    const ftlBody = renderRoad("en", {}, ftl, { ...roadRequest, mode: "FTL" }).body;
    expect(ftlBody).toContain("  - Full truckload (per truck): EUR 850.00");
    expect(ftlBody).toContain("  - Diesel surcharge (26.0 %): EUR 221.00");
    for (const language of LANGUAGES) {
      for (const code of ["FRT", "TRK", "FSC", "MAUT"]) {
        expect(chargeKey(code), code).toBe(`ch_${code}`);
        expect(PHRASES[language][`ch_${code}`], `${language} ${code}`).toBeTruthy();
      }
      expect(renderRoad(language).body).not.toContain(PHRASES[language].ch_OTHER!);
    }
  });

  it("an FTL quote's cargo line is the truck, in each locale, after the mode; its route is door to door", () => {
    for (const language of LANGUAGES) {
      const body = renderRoad(language, {}, ftl, { ...roadRequest, mode: "FTL" }).body;
      expect(body, language).toContain(`${MODE_LABEL[language]}: ${MODE.FTL[language]} · ${PHRASES[language].cargo}: ${FTL_CARGO[language]}\n`);
      expect(body, language).toContain(`${ROUTE_LABEL[language]}: ${ROUTE[language]}`);
    }
    expect(cargoText(ftl.candidates[0]!.legs[0]!.quantities, "en", "en-GB", "FTL")).toBe(FTL_CARGO.en);
    expect(() => cargoText(ftl.candidates[0]!.legs[0]!.quantities, "en", "en-GB")).toThrow(); // no mode: fail closed
  });

  it("road assumption lines: door-to-door road service and the services not included — never a port or airport line, for any incoterm", () => {
    for (const language of LANGUAGES) {
      for (const incoterm of [...IncotermSchema.options, null]) {
        const lines = assumptionLines(language, { ...roadRequest, incoterm }, "LTL");
        expect(lines, `${language} ${incoterm}`).toEqual([ROAD_SERVICE[language], NOT_INCLUDED[language]]);
        expect(assumptionLines(language, { ...roadRequest, incoterm }, "FTL")).toEqual(lines);
      }
      const body = renderRoad(language).body;
      expect(body, language).toContain(`• ${ROAD_SERVICE[language]}\n• ${NOT_INCLUDED[language]}`);
      expect(body, language).not.toContain(PHRASES[language].assume_port!);
      expect(body, language).not.toContain(PHRASES[language].assume_airport!);
    }
    const unknown = { ...roadRequest, cargo: { ...roadRequest.cargo, dangerous_goods: null } };
    expect(assumptionLines("en", unknown, "LTL")).toEqual([PHRASES.en.assume_general, ROAD_SERVICE.en, NOT_INCLUDED.en]);
  });

  it("volume-only groupage (no piece dimensions): a line says the stated volume priced it and loading metres were not assessed — in each locale (final review)", () => {
    const VOLUME_ONLY: Record<DraftChoice["language"], string> = {
      en: "Priced on the stated volume; loading metres not assessed (no piece dimensions given).",
      nl: "Geprijsd op het opgegeven volume; laadmeters niet beoordeeld (geen afmetingen per collo opgegeven).",
      de: "Berechnet nach dem angegebenen Volumen; Lademeter nicht ermittelt (keine Packstückmaße angegeben).",
      es: "Cotizado sobre el volumen indicado; metros lineales no evaluados (no se indicaron las medidas de los bultos).",
      pt: "Cotado sobre o volume informado; metros lineares não avaliados (medidas dos volumes não informadas).",
      zh: "按所报体积计价；未评估装载米（未提供每件尺寸）。",
    };
    const volumeOnly = { ...roadRequest, cargo: { ...roadRequest.cargo, pieces: [], stated_total_weight: { value: "800", unit: "kg" as const }, stated_total_volume: { value: "3.456", unit: "cbm" as const } } };
    const priced = roadPrice([W18_LINE], "LTL", volumeOnly.cargo);
    for (const language of LANGUAGES) {
      expect(assumptionLines(language, volumeOnly, "LTL"), language).toEqual([VOLUME_ONLY[language], ROAD_SERVICE[language], NOT_INCLUDED[language]]);
      expect(renderRoad(language, {}, priced, volumeOnly).body, language).toContain(`• ${VOLUME_ONLY[language]}\n`);
      expect(assumptionLines(language, roadRequest, "LTL"), language).not.toContain(VOLUME_ONLY[language]); // pieces given: assessed
      expect(assumptionLines(language, volumeOnly, "FTL"), language).not.toContain(VOLUME_ONLY[language]); // a truck has no LDM term
    }
  });

  it("a cost-based road option is not itemised: charge names and total only; the weights, % and index are still stated", () => {
    const buy = roadPrice([{ ...W18_LINE, price_kind: "BUY" }], "LTL", W1_CARGO, roadCtx({
      fuel_indices: [fuelIndex()],
      margin_rules: [{ id: "LTL", match: { mode: "LTL" }, kind: "MARKUP_ON_BUY", value: Dec.parse("0.10"), applies_to: ["FREIGHT", "SURCHARGE"], priority: 0 }],
    }));
    const en = renderRoad("en", {}, buy).body;
    expect(en).toContain("  Includes: Groupage freight, Diesel surcharge, Road toll (Maut)");
    expect(en).not.toMatch(/ {2}- .*: EUR/);
    expect(en).toContain(`Cargo: ${CARGO.en}`);
    expect(en).toContain(`\n  ${FUEL.en}\n  ${TOLL.en}\n  Includes:`);
  });

  it("a road option never names the subcontracted haulier, even when the tenant shows carriers (final review); air still does", () => {
    expect(renderRoad("en").body).not.toContain("Linkroad");
    const shown = renderRoad("en", { carrier_labels: { Linkroad: "Linkroad" } }).body;
    expect(shown).not.toContain("Linkroad");
    expect(shown).toContain("Option 1 · approx. 2 days transit");
    expect(carrierLabel(w18.candidates[0]!, { carrier_labels: { Linkroad: "Linkroad" } })).toBeNull(); // air: "Option 1 · Linkair" above
  });

  it("an option rated on other factors states its own chargeable weight under its heading", () => {
    // Roadhold: 0.8 ldm × 1,750 = 1,400 kg; band B 14 × 9.50 = 133.00 > floor 120.00; + 19.95 fuel + 5.88 toll
    // = 158.83 — option 1, so the quote's cargo line is its; Linkroad's 1,500 kg (170.18) is stated under option 2.
    const two = roadPrice([W18_LINE, { ...W18_LINE, id: "G2", offer_id: "G2", carrier: "Roadhold", chargeable_weight: { kg_per_m3: "330", kg_per_ldm: "1750", rounding: [{ step_kg: "100" }] } }]);
    const body = renderRoad("en", {}, two).body;
    expect(body).toContain("Cargo: Chargeable weight 1,400 kg (actual 800 kg, volume 1,140 kg, 0.8 loading metres → 1,400 kg)");
    const [opt1, opt2] = body.split("\n\nOption ").slice(1);
    expect(opt1).toContain("  Total: EUR 158.83");
    expect(opt1).not.toContain("  Cargo:");
    expect(opt2).toContain(`  Cargo: ${CARGO.en}`);
  });
});

describe("pricing date (H4) — a forward rate says from when it applies", () => {
  // Quoted 21 Oct for cargo ready 10 Nov, from a tariff that starts 1 Nov.
  const forwardTariff = (() => { const r = loadTariff({ ...tw, valid_from: "2026-11-01" }); if (!r.ok) throw new Error(r.errors.join()); return r.tariff; })();
  const forwardRequest: ShipmentRequest = { ...request, ready_date: "2026-11-10" };
  const forward = price({ mode: "FCL", origin: "CNSHA", destination: "NLRTM", cargo: normalizeCargo(request.cargo), ready_date: "2026-11-10" }, [forwardTariff], ctx);
  const FROM: Record<(typeof LANGUAGES)[number], string> = {
    en: "Rates apply to cargo ready from 1 Nov 2026",
    nl: "Tarieven gelden voor lading gereed vanaf 1 nov 2026",
    de: "Die Raten gelten für Ladung, die ab 01.11.2026 ladebereit ist",
    es: "Tarifas aplicables a carga lista a partir del 1 nov 2026",
    pt: "Tarifas válidas para carga pronta a partir de 1 de nov. de 2026",
    zh: "运价适用于 2026年11月1日 起货好的货物",
  };
  const renderIn = (language: (typeof LANGUAGES)[number], r: typeof result, req: ShipmentRequest) => {
    if (r.kind !== "priced") throw new Error(JSON.stringify(r));
    return renderQuoteEmail({ choice: { ...choice, language }, tenant, request: req, result: r }).body;
  };
  it("the line appears under the option in each locale when its rates start after the quote date", () => {
    for (const language of LANGUAGES) expect(renderIn(language, forward, forwardRequest), language).toContain(`\n  ${FROM[language]}\n`);
  });
  it("and never when the rates already apply on the quote date", () => {
    for (const language of LANGUAGES) expect(renderIn(language, result, request), language).not.toContain(FROM[language].slice(0, 8));
  });
});
