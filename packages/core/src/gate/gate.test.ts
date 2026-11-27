import { describe, it, expect } from "vitest";
import { gateRequest as gate } from "./gate.js";
import { scanCargoHazards, type CargoHazards } from "./hazards.js";
import { modeModule } from "../modes/modes.js";
import type { ShipmentRequest } from "../request/schema.js";

/** Most checks here are about the model's facts; the email text scans clean. */
/** By default the email names both ends as the request does (the road postcode check reads the text). */
const textOf = (r: ShipmentRequest) => [r.origin, r.destination].map((p) => `${p.raw} ${p.postcode ?? ""}`).join("\n");
const gateWith = (r: ShipmentRequest, hazards: CargoHazards, text = textOf(r)) => gate(r, { hazards, text });
const gateRequest = (r: ShipmentRequest) => gateWith(r, scanCargoHazards(""));

const req = (over: Partial<ShipmentRequest> = {}, cargo: Partial<ShipmentRequest["cargo"]> = {}): ShipmentRequest => ({
  mode: "FCL", service: "PORT_TO_PORT",
  origin: { raw: "Shanghai", unlocode: "CNSHA", iata: null, country: "CN", postcode: null },
  destination: { raw: "Rotterdam", unlocode: "NLRTM", iata: null, country: "NL", postcode: null },
  cargo: { containers: [{ type_raw: "40HC", qty: 2 }], pieces: [], stated_total_weight: null, stated_total_volume: null, commodity: "toys", dangerous_goods: null, temperature_controlled: null, ...cargo },
  incoterm: "FOB", ready_date: null, requester_name: "Wei", requester_company: "Acme", field_confidence: [], overall_confidence: 0.9,
  injection_detected: false, model_notes: { missing: [], conflicting: [] }, ...over,
});

describe("gate v2 — ordered, deterministic, named fields", () => {
  it("passes a complete port-to-port FCL request with price input", () => {
    const g = gateRequest(req());
    expect(g.pass).toBe(true);
    if (g.pass) expect(g.input).toMatchObject({ mode: "FCL", origin: "CNSHA", destination: "NLRTM" });
  });
  it("identity first: unresolved ports → missing_required_field naming them", () => {
    const g = gateRequest(req({ origin: { raw: "somewhere in China", unlocode: null, iata: null, country: "CN", postcode: null } }));
    expect(g).toMatchObject({ pass: false, reason: "missing_required_field", missing_fields: ["origin"] });
  });
  it("mode unknown → missing; mode without a module → out_of_scope_mode", () => {
    expect(gateRequest(req({ mode: "UNKNOWN" }))).toMatchObject({ reason: "missing_required_field", missing_fields: ["mode"] });
    expect(gateRequest(req({ mode: "EXPRESS" }))).toMatchObject({ reason: "out_of_scope_mode" });
  });
  it("door services are out of scope in P1a; an unstated service is asked for", () => {
    expect(gateRequest(req({ service: "DOOR_TO_DOOR" }))).toMatchObject({ reason: "out_of_scope_service" });
    expect(gateRequest(req({ service: "UNKNOWN" }))).toMatchObject({ reason: "missing_required_field", missing_fields: ["service"] });
  });
  it("dangerous goods, temperature control or reefer equipment → out_of_scope_cargo", () => {
    expect(gateRequest(req({}, { dangerous_goods: true }))).toMatchObject({ reason: "out_of_scope_cargo" });
    expect(gateRequest(req({}, { temperature_controlled: true }))).toMatchObject({ reason: "out_of_scope_cargo" });
    expect(gateRequest(req({}, { containers: [{ type_raw: "40RF", qty: 1 }] }))).toMatchObject({ reason: "out_of_scope_cargo" });
  });
  it("completeness is mode-aware (FCL needs containers; LCL needs weight + volume)", () => {
    expect(gateRequest(req({}, { containers: [{ type_raw: "box", qty: 1 }] }))).toMatchObject({ reason: "missing_required_field", missing_fields: ["containers"] });
    expect(gateRequest(req({ mode: "LCL" }, { containers: [], stated_total_weight: { value: "800", unit: "kg" } }))).toMatchObject({ reason: "missing_required_field", missing_fields: ["volume"] });
  });
  it("conflicting cargo facts escalate rather than picking one", () => {
    const piece = { qty: 2, length: { value: "100", unit: "cm" as const }, width: { value: "100", unit: "cm" as const }, height: { value: "100", unit: "cm" as const }, weight_each: { value: "500", unit: "kg" as const }, stackable: true };
    const g = gateRequest(req({ mode: "LCL" }, { containers: [], pieces: [piece], stated_total_weight: { value: "2000", unit: "kg" } }));
    expect(g).toMatchObject({ reason: "conflicting_cargo" });
  });
});

describe("Codex review (task 7) — identity invariant", () => {
  it("origin equal to destination is rejected", () => {
    const g = gateRequest(req({ destination: { raw: "Shanghai", unlocode: "CNSHA", iata: null, country: "CN", postcode: null } }));
    expect(g).toMatchObject({ pass: false, reason: "ambiguous_request" });
  });
});

describe("pricing review — implausible totals are named, never a crash", () => {
  const huge = { value: "999999999.999999", unit: "m" as const };
  it("a schema-valid but absurd piece list → request_too_large (was: Dec.parse length crash)", () => {
    const r = gateRequest(
      req({ mode: "LCL" }, { containers: [], pieces: [{ qty: 10_000, length: huge, width: huge, height: huge, weight_each: null, stackable: null }] }),
    );
    expect(r).toMatchObject({ pass: false, reason: "request_too_large" });
  });
  it("a stated weight above 1,000,000 t → request_too_large", () => {
    const r = gateRequest(req({ mode: "LCL" }, { containers: [], stated_total_weight: { value: "1000000001", unit: "t" }, stated_total_volume: { value: "5", unit: "cbm" } }));
    expect(r).toMatchObject({ pass: false, reason: "request_too_large" });
  });
});

describe("gate — code ↔ place-text check (architecture review #6)", () => {
  it("a well-formed but wrong port code escalates as ambiguous, naming the field", () => {
    const r = gateRequest(req({ destination: { raw: "Antwerp", unlocode: "NLRTM", iata: null, country: "BE", postcode: null } }));
    expect(r).toMatchObject({ pass: false, reason: "ambiguous_request", missing_fields: ["destination"] });
  });
});

describe("P1a close-out A1/A2 — partly weighed pieces and zero quantities", () => {
  const cm = (v: string) => ({ value: v, unit: "cm" as const });
  const cube = (qty: number, kg: string | null) => ({ qty, length: cm("50"), width: cm("50"), height: cm("50"), weight_each: kg ? { value: kg, unit: "kg" as const } : null, stackable: null });
  const lcl = (stated: string) => req({ mode: "LCL" }, { containers: [], pieces: [cube(2, "2000"), cube(1, null)], stated_total_weight: { value: stated, unit: "kg" } });
  it("stated 600 kg below the 4000 kg of weighed pieces → conflicting_cargo (weight), not priced on 600 kg", () => {
    expect(gateRequest(lcl("600"))).toMatchObject({ pass: false, reason: "conflicting_cargo", missing_fields: ["weight"] });
  });
  it("stated 4100 kg above the lower bound → passes; chargeable weight 4100 kg", () => {
    const g = gateRequest(lcl("4100"));
    expect(g.pass).toBe(true);
    if (!g.pass) return;
    expect(g.cargo.weight_kg?.toString()).toBe("4100");
    expect(modeModule("LCL")!.quantities(g.input.cargo).weight_tonnes?.toString()).toBe("4.1");
  });
  it("stated totals that round to zero → missing_required_field (weight, volume), never a zero quote", () => {
    const g = gateRequest(req({ mode: "LCL" }, { containers: [], stated_total_weight: { value: "0.0004", unit: "kg" }, stated_total_volume: { value: "0.000001", unit: "cft" } }));
    expect(g).toMatchObject({ pass: false, reason: "missing_required_field", missing_fields: ["weight", "volume"] });
  });
});

describe("gate — a stated mode that is not priced is decided before port identity (live gate m20)", () => {
  it("a mode with no pricing module (express) escalates out_of_scope_mode, not 'ask for the port'", () => {
    const r = gateRequest(req({ mode: "EXPRESS", destination: { raw: "Lyon", unlocode: null, iata: null, country: "FR", postcode: "69001" } }));
    expect(r).toMatchObject({ pass: false, reason: "out_of_scope_mode" });
  });
  it("road freight from Shanghai to Lyon is never asked for a port: CN is not a road country → out_of_scope_lane (P1b road R1)", () => {
    const r = gateRequest(req({ mode: "FTL", service: "UNKNOWN", destination: { raw: "Lyon", unlocode: null, iata: null, country: "FR", postcode: "69001" } }, { containers: [] }));
    expect(r).toMatchObject({ pass: false, reason: "out_of_scope_lane", missing_fields: [] });
  });
  it("air freight is identified by airport, never asked for a seaport code (P1b air T1)", () => {
    const r = gateRequest(req({ mode: "AIR", origin: { raw: "Johannesburg (JNB)", unlocode: null, iata: "JNB", country: "ZA", postcode: null }, destination: { raw: "London Heathrow (LHR)", unlocode: null, iata: "LHR", country: "GB", postcode: null } }, { containers: [] }));
    expect(r).toMatchObject({ pass: false, reason: "missing_required_field", missing_fields: ["weight", "volume"] }); // asks for the cargo, not a port
  });
  it("an unknown mode with a missing port still asks for the port first", () => {
    const r = gateRequest(req({ mode: "UNKNOWN", destination: { raw: "", unlocode: null, iata: null, country: null, postcode: null } }));
    expect(r).toMatchObject({ pass: false, reason: "missing_required_field", missing_fields: ["destination"] });
  });
});

describe("gate — a door service is decided before port identity (held-out h09)", () => {
  it("a door pickup with no origin port escalates out_of_scope_service, not 'ask for the port'", () => {
    const r = gateRequest(req({ service: "DOOR_TO_PORT", origin: { raw: "Bao'an District, Shenzhen 518101", unlocode: null, iata: null, country: "CN", postcode: "518101" } }));
    expect(r).toMatchObject({ pass: false, reason: "out_of_scope_service" });
  });
});

describe("gate — hazard scan backstop (P1a close-out B1)", () => {
  const dg = scanCargoHazards("Cargo: lithium-ion batteries UN3480, class 9.");
  const cold = scanCargoHazards("Frozen seafood, set at -18°C.");
  for (const flag of [false, null] as const) {
    it(`model dangerous_goods ${String(flag)} + scan DG markers → out_of_scope_cargo naming the markers`, () => {
      const g = gateWith(req({}, { dangerous_goods: flag }), dg);
      expect(g).toMatchObject({ pass: false, reason: "out_of_scope_cargo", missing_fields: [] });
      if (!g.pass) expect(g.detail).toContain("UN3480");
    });
    it(`model temperature_controlled ${String(flag)} + scan reefer markers → out_of_scope_cargo naming the markers`, () => {
      const g = gateWith(req({}, { temperature_controlled: flag }), cold);
      expect(g).toMatchObject({ pass: false, reason: "out_of_scope_cargo", missing_fields: [] });
      if (!g.pass) expect(g.detail).toContain("-18°C");
    });
  }
  it("special cargo is decided before completeness: UN3480 with an unresolved origin names the DG, not the port (review R1 LOW 6)", () => {
    const noOrigin = req({ origin: { raw: "somewhere in China", unlocode: null, iata: null, country: "CN", postcode: null }, mode: "UNKNOWN", service: "UNKNOWN" });
    const g = gateWith(noOrigin, dg);
    expect(g).toMatchObject({ pass: false, reason: "out_of_scope_cargo" });
    if (!g.pass) expect(g.detail).toContain("UN3480");
    expect(gateWith(req({}, { dangerous_goods: true, containers: [] }), scanCargoHazards(""))).toMatchObject({ reason: "out_of_scope_cargo" });
    expect(gateWith(req({ service: "DOOR_TO_DOOR" }, { temperature_controlled: true }), scanCargoHazards(""))).toMatchObject({ reason: "out_of_scope_cargo" });
  });
  it("a clean scan changes nothing: the same request passes", () => {
    expect(gateWith(req({}, { dangerous_goods: null, temperature_controlled: null }), scanCargoHazards("toys, general cargo")).pass).toBe(true);
  });
});

describe("review R1 — a derived volume of 0 conflicts with a stated one", () => {
  it("1 mm³ piece + stated 2 m³ (+ stated weight) → conflicting_cargo (volume), not missing volume", () => {
    const mm = { value: "1", unit: "mm" as const };
    const r = gateRequest(req({ mode: "LCL" }, { containers: [], pieces: [{ qty: 1, length: mm, width: mm, height: mm, weight_each: { value: "10", unit: "kg" }, stackable: null }], stated_total_volume: { value: "2", unit: "cbm" } }));
    expect(r).toMatchObject({ pass: false, reason: "conflicting_cargo", missing_fields: ["volume"] });
  });
});

describe("gate — AIR ends are airports, identified by IATA code (P1b air T1)", () => {
  const airport = (raw: string, iata: string | null, unlocode: string | null = null) => ({ raw, unlocode, iata, country: null, postcode: null });
  const air = (over: Partial<ShipmentRequest> = {}) =>
    req({ mode: "AIR", origin: airport("Johannesburg (JNB)", "JNB"), destination: airport("London Heathrow", "LHR"), ...over }, {
      containers: [], stated_total_weight: { value: "300", unit: "kg" },
      pieces: [{ qty: 2, length: { value: "120", unit: "cm" }, width: { value: "80", unit: "cm" }, height: { value: "100", unit: "cm" }, weight_each: null, stackable: null }],
    });
  it("'London Heathrow' + LHR is a consistent airport pair: the request passes with airport codes as its ends", () => {
    const g = gateRequest(air());
    expect(g.pass).toBe(true);
    if (g.pass) expect(g.input).toMatchObject({ mode: "AIR", origin: "JNB", destination: "LHR" });
  });
  it("'Heathrow' + JFK contradicts → ambiguous_request naming the end", () => {
    expect(gateRequest(air({ destination: airport("Heathrow", "JFK") }))).toMatchObject({ pass: false, reason: "ambiguous_request", missing_fields: ["destination"] });
  });
  it("AIR without an IATA code → missing_required_field, even when a seaport code is present", () => {
    expect(gateRequest(air({ destination: airport("London", null, "GBLON") }))).toMatchObject({ pass: false, reason: "missing_required_field", missing_fields: ["destination"] });
    expect(gateRequest(air({ origin: airport("Johannesburg", null), destination: airport("London", null) }))).toMatchObject({ reason: "missing_required_field", missing_fields: ["origin", "destination"] });
  });
  it("an IATA code that is not in the airport list → missing_required_field", () => {
    expect(gateRequest(air({ origin: airport("Somewhere", "XYZ") }))).toMatchObject({ pass: false, reason: "missing_required_field", missing_fields: ["origin"] });
  });
  it("the same airport at both ends → ambiguous_request", () => {
    expect(gateRequest(air({ origin: airport("Heathrow", "LHR") }))).toMatchObject({ pass: false, reason: "ambiguous_request", missing_fields: ["origin", "destination"] });
  });
  it("air completeness and conflicts reuse the cargo rules (P1b air T2)", () => {
    expect(gateRequest(air({}))).toMatchObject({ pass: true });
    const noWeight = req({ mode: "AIR", origin: airport("JNB", "JNB"), destination: airport("LHR", "LHR") }, { containers: [], stated_total_volume: { value: "1.92", unit: "cbm" } });
    expect(gateRequest(noWeight)).toMatchObject({ pass: false, reason: "missing_required_field", missing_fields: ["weight"] });
    const weighed = { qty: 2, length: { value: "120", unit: "cm" as const }, width: { value: "80", unit: "cm" as const }, height: { value: "100", unit: "cm" as const }, weight_each: { value: "200", unit: "kg" as const }, stackable: null };
    const conflict = req({ mode: "AIR", origin: airport("JNB", "JNB"), destination: airport("LHR", "LHR") }, { containers: [], pieces: [weighed], stated_total_weight: { value: "300", unit: "kg" } });
    expect(gateRequest(conflict)).toMatchObject({ pass: false, reason: "conflicting_cargo", missing_fields: ["weight"] });
  });
  it("sea modes still identify ends by UN/LOCODE (an IATA code alone is not a port)", () => {
    expect(gateRequest(req({ destination: airport("Rotterdam", "AMS") }))).toMatchObject({ pass: false, reason: "missing_required_field", missing_fields: ["destination"] });
  });
});

describe("review A — air and LCL do not price container or ULD lines; air has a plausibility bound (P1b air)", () => {
  const airport = (raw: string, iata: string) => ({ raw, unlocode: null, iata, country: null, postcode: null });
  const stated = { stated_total_weight: { value: "1500", unit: "kg" as const }, stated_total_volume: { value: "6", unit: "cbm" as const } };
  const air = (cargo: Partial<ShipmentRequest["cargo"]>) => req({ mode: "AIR", origin: airport("Amsterdam", "AMS"), destination: airport("New York", "JFK") }, { containers: [], ...stated, ...cargo });
  it.each([["AKE", 2], ["PMC pallet", 1], ["40HC", 1]] as const)("AIR with a container line '%s' → out_of_scope_container, never loose cargo", (type_raw, qty) => {
    expect(gateRequest(air({ containers: [{ type_raw, qty }] }))).toMatchObject({ pass: false, reason: "out_of_scope_container", missing_fields: ["containers"] });
  });
  it("LCL with a container line → out_of_scope_container", () => {
    const lcl = req({ mode: "LCL" }, { containers: [{ type_raw: "40HC", qty: 1 }], ...stated });
    expect(gateRequest(lcl)).toMatchObject({ pass: false, reason: "out_of_scope_container", missing_fields: ["containers"] });
  });
  it("loose AIR and LCL cargo still pass; FCL keeps its containers", () => {
    expect(gateRequest(air({})).pass).toBe(true);
    expect(gateRequest(req({ mode: "LCL" }, { containers: [], ...stated })).pass).toBe(true);
    expect(gateRequest(req()).pass).toBe(true);
  });
  it("AIR above 150,000 kg gross or 900 m³ → request_too_large (999,999,999 kg is not quoted)", () => {
    expect(gateRequest(air({ stated_total_weight: { value: "999999999", unit: "kg" } }))).toMatchObject({ pass: false, reason: "request_too_large" });
    expect(gateRequest(air({ stated_total_weight: { value: "150001", unit: "kg" } }))).toMatchObject({ pass: false, reason: "request_too_large" });
    expect(gateRequest(air({ stated_total_volume: { value: "900.000001", unit: "cbm" } }))).toMatchObject({ pass: false, reason: "request_too_large" });
    expect(gateRequest(air({ stated_total_weight: { value: "150000", unit: "kg" }, stated_total_volume: { value: "900", unit: "cbm" } })).pass).toBe(true);
    // the bound is air's own: an LCL request of the same size still passes
    expect(gateRequest(req({ mode: "LCL" }, { containers: [], stated_total_weight: { value: "150001", unit: "kg" }, stated_total_volume: { value: "6", unit: "cbm" } })).pass).toBe(true);
  });
});

describe("gate — road ends are doors: country + postcode (P1b road R1, design §1)", () => {
  const door = (raw: string, country: string | null, postcode: string | null) => ({ raw, unlocode: null, iata: null, country, postcode });
  const pallets = [{ qty: 2, length: { value: "120", unit: "cm" as const }, width: { value: "80", unit: "cm" as const }, height: { value: "180", unit: "cm" as const }, weight_each: { value: "400", unit: "kg" as const }, stackable: false }];
  const road = (over: Partial<ShipmentRequest> = {}) =>
    req({ mode: "LTL", service: "DOOR_TO_DOOR", origin: door("Venlo", "NL", "5928"), destination: door("Frankfurt am Main", "DE", "60311"), incoterm: null, ...over }, { containers: [], pieces: pallets });

  it("a complete groupage request passes, priced between door keys (country-postcode)", () => {
    const g = gateRequest(road());
    expect(g.pass).toBe(true);
    if (g.pass) expect(g.input).toMatchObject({ mode: "LTL", origin: "NL-5928", destination: "DE-60311" });
    const nl = gateRequest(road({ origin: door("Rotterdam", "NL", "3011 ab"), destination: door("Dresden", "DE", "01067") }));
    expect(nl.pass && [nl.input.origin, nl.input.destination]).toEqual(["NL-3011AB", "DE-01067"]);
  });
  it("groupage needs a weight and a volume (pieces or a stated m³); FTL needs the gross weight (one truck must take it), no volume", () => {
    const ends = { mode: "LTL" as const, service: "DOOR_TO_DOOR" as const, origin: door("Venlo", "NL", "5928"), destination: door("Frankfurt", "DE", "60311") };
    expect(gateRequest(road({}))).toMatchObject({ pass: true });
    expect(gateRequest(req(ends, { containers: [], stated_total_volume: { value: "2", unit: "cbm" } }))).toMatchObject({ reason: "missing_required_field", missing_fields: ["weight"] });
    expect(gateRequest(req({ ...ends, mode: "FTL" }, { containers: [] }))).toMatchObject({ reason: "missing_required_field", missing_fields: ["weight"] });
    expect(gateRequest(req({ ...ends, mode: "FTL" }, { containers: [], stated_total_weight: { value: "18", unit: "t" } }))).toMatchObject({ pass: true });
  });
  it("road does not price container lines", () => {
    expect(gateRequest(req({ mode: "FTL", service: "DOOR_TO_DOOR", origin: door("Venlo", "NL", "5928"), destination: door("Frankfurt", "DE", "60311") }))).toMatchObject({ reason: "out_of_scope_container" });
  });
  it("a missing postcode or country → missing_required_field naming the end", () => {
    expect(gateRequest(road({ destination: door("Frankfurt", "DE", null) }))).toMatchObject({ pass: false, reason: "missing_required_field", missing_fields: ["destination"] });
    expect(gateRequest(road({ origin: door("Venlo", null, "5928") }))).toMatchObject({ pass: false, reason: "missing_required_field", missing_fields: ["origin"] });
    expect(gateRequest(road({ origin: door("", null, null), destination: door("", null, null) }))).toMatchObject({ missing_fields: ["origin", "destination"] });
  });
  it("a malformed postcode → missing_required_field (DE has five digits)", () => {
    expect(gateRequest(road({ destination: door("Frankfurt", "DE", "6031") }))).toMatchObject({ pass: false, reason: "missing_required_field", missing_fields: ["destination"] });
  });
  it("a road end outside the road countries → out_of_scope_lane, decided before asking for a missing end", () => {
    const r = gateRequest(road({ origin: door("Zürich", "CH", "8001"), destination: door("Frankfurt", "DE", null) }));
    expect(r).toMatchObject({ pass: false, reason: "out_of_scope_lane", missing_fields: [] });
    if (!r.pass) expect(r.detail).toContain("CH");
  });
  it("the same door at both ends → ambiguous_request", () => {
    expect(gateRequest(road({ destination: door("Venlo", "NL", "5928") }))).toMatchObject({ pass: false, reason: "ambiguous_request", missing_fields: ["origin", "destination"] });
  });
  it.each(["PORT_TO_PORT", "DOOR_TO_PORT", "PORT_TO_DOOR"] as const)("road with a port-based service (%s) → ambiguous_request on the service", (service) => {
    expect(gateRequest(road({ service }))).toMatchObject({ pass: false, reason: "ambiguous_request", missing_fields: ["service"] });
  });
  it("an unstated service on road is door to door: it is not asked for", () => {
    expect(gateRequest(road({ service: "UNKNOWN" }))).toMatchObject({ pass: true });
  });
  it("sea and air door services are unchanged: still out_of_scope_service", () => {
    expect(gateRequest(req({ service: "DOOR_TO_DOOR" }))).toMatchObject({ reason: "out_of_scope_service" });
    const airport = (raw: string, iata: string) => ({ raw, unlocode: null, iata, country: null, postcode: null });
    expect(gateRequest(req({ mode: "AIR", service: "DOOR_TO_DOOR", origin: airport("Amsterdam", "AMS"), destination: airport("New York", "JFK") }, { containers: [] }))).toMatchObject({ reason: "out_of_scope_service" });
  });
  it("special cargo still comes first on road", () => {
    expect(gateRequest(road({ destination: door("", null, null) }))).toMatchObject({ reason: "missing_required_field" });
    expect(gateWith(road({ destination: door("", null, null) }), scanCargoHazards("ADR class 3, UN1263 paint"))).toMatchObject({ reason: "out_of_scope_cargo" });
  });
});

describe("gate — a road postcode must come from the email (review A M6)", () => {
  const door = (raw: string, country: string | null, postcode: string | null) => ({ raw, unlocode: null, iata: null, country, postcode });
  const pallets = [{ qty: 2, length: { value: "120", unit: "cm" as const }, width: { value: "80", unit: "cm" as const }, height: { value: "100", unit: "cm" as const }, weight_each: { value: "400", unit: "kg" as const }, stackable: false }];
  const road = (origin = door("Rotterdam", "NL", "3011AB"), destination = door("Frankfurt", "DE", "60311")) =>
    req({ mode: "LTL", service: "DOOR_TO_DOOR", origin, destination, incoterm: null }, { containers: [], pieces: pallets });
  const clean = scanCargoHazards("");
  it("a postcode the email does not contain → ambiguous_request naming the end", () => {
    expect(gateWith(road(), clean, "Groupage from Rotterdam 3011 AB to Frankfurt please")).toMatchObject({ pass: false, reason: "ambiguous_request", missing_fields: ["destination"] });
    expect(gateWith(road(), clean, "Groupage from Rotterdam to Frankfurt please")).toMatchObject({ pass: false, reason: "ambiguous_request", missing_fields: ["origin", "destination"] });
  });
  it("compared after normalisation: '3011 ab', 'D-60311', 'DE-60311' and 'PL 00 001' are the same postcodes", () => {
    expect(gateWith(road(), clean, "Pickup Coolsingel 40, 3011 ab Rotterdam; delivery D-60311 Frankfurt").pass).toBe(true);
    expect(gateWith(road(), clean, "From NL-3011AB to DE-60311").pass).toBe(true);
    expect(gateWith(road(door("Warsaw", "PL", "00-001")), clean, "Warszawa PL 00 001 → 60311 Frankfurt").pass).toBe(true);
  });
  it("not part of a longer number, and an NL postcode's letters must match what the email wrote", () => {
    expect(gateWith(road(), clean, "Ref 1603112, from 3011AB")).toMatchObject({ reason: "ambiguous_request", missing_fields: ["destination"] });
    expect(gateWith(road(door("Venlo", "NL", "5928AB")), clean, "From 5928 Venlo to 60311 Frankfurt")).toMatchObject({ reason: "ambiguous_request", missing_fields: ["origin"] });
    expect(gateWith(road(door("Venlo", "NL", "5928")), clean, "From 5928 AB Venlo to 60311 Frankfurt").pass).toBe(true);
  });
  it("the subject counts as email text, and sea/air requests are not read for postcodes", () => {
    expect(gateWith(road(), clean, "Quote 3011AB → 60311\n\nPlease quote, thanks").pass).toBe(true);
    expect(gateWith(req(), clean, "").pass).toBe(true);
  });
});

describe("gate — a road door must agree with its written country and town (P1b road final review)", () => {
  const door = (raw: string, country: string, postcode: string) => ({ raw, unlocode: null, iata: null, country, postcode });
  const pallets = [{ qty: 2, length: { value: "120", unit: "cm" as const }, width: { value: "80", unit: "cm" as const }, height: { value: "100", unit: "cm" as const }, weight_each: { value: "400", unit: "kg" as const }, stackable: false }];
  const road = (origin: ReturnType<typeof door>, destination: ReturnType<typeof door>) =>
    req({ mode: "LTL", service: "DOOR_TO_DOOR", origin, destination, incoterm: null }, { containers: [], pieces: pallets });
  const hamburg = door("22113 Hamburg", "DE", "22113");
  const at = (r: ShipmentRequest) => gateWith(r, scanCargoHazards(""));

  it("'5020 Salzburg, Österreich' extracted as NL-5020 → ambiguous_request naming the end", () => {
    expect(at(road(hamburg, door("5020 Salzburg, Österreich", "NL", "5020")))).toMatchObject({ pass: false, reason: "ambiguous_request", missing_fields: ["destination"] });
  });
  it("a written country that contradicts the extracted one, in any of several languages → ambiguous_request", () => {
    for (const raw of ["Salzburg, Austria", "Oostenrijk", "Autriche", "Österreich", "Oesterreich", "奥地利"]) {
      expect(at(road(hamburg, door(raw, "NL", "5020"))), raw).toMatchObject({ reason: "ambiguous_request", missing_fields: ["destination"] });
    }
    expect(at(road(door("Venlo, Deutschland", "NL", "5928"), hamburg))).toMatchObject({ reason: "ambiguous_request", missing_fields: ["origin"] });
  });
  it("a town the postcode data gives this postcode in another covered country → ambiguous_request", () => {
    expect(at(road(hamburg, door("5020 Salzburg", "NL", "5020")))).toMatchObject({ reason: "ambiguous_request", missing_fields: ["destination"] });
  });
  it("agreeing text passes: the extracted country by name, its own town, or a town and country together", () => {
    for (const [raw, country, postcode] of [
      ["5020 Salzburg, Österreich", "AT", "5020"], ["Venlo, Nederland", "NL", "5928"], ["Keulen, Duitsland (50667)", "DE", "50667"],
      ["Stuttgart (Allemagne, 70173)", "DE", "70173"], ["1012 AB Amsterdam (Niederlande)", "NL", "1012AB"], ["Venlo (Pays-Bas, 5928 NZ)", "NL", "5928NZ"],
      ["8530 Deutschlandsberg", "AT", "8530"], ["Frankfurt am Main, Germany", "DE", "60311"],
    ] as const) {
      expect(at(road(hamburg, door(raw, country, postcode))).pass, raw).toBe(true);
    }
  });
  it("an NL postcode's two letters are not a town ('3665 AS' is not BE-3665 As)", () => {
    expect(at(road(door("3665 AS Glimmen", "NL", "3665AS"), hamburg)).pass).toBe(true);
  });
});

describe("gate — an unknown mode between addresses asks for the mode, not the ports (review A L3)", () => {
  const door = (raw: string, country: string, postcode: string) => ({ raw, unlocode: null, iata: null, country, postcode });
  it("UNKNOWN mode, postcode ends → missing_required_field (mode)", () => {
    const r = req({ mode: "UNKNOWN", service: "UNKNOWN", origin: door("Rotterdam", "NL", "3011AB"), destination: door("Frankfurt", "DE", "60311") }, { containers: [] });
    expect(gateRequest(r)).toMatchObject({ pass: false, reason: "missing_required_field", missing_fields: ["mode"] });
  });
});
