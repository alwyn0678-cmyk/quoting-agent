import type { ChargeWire, RateLineWire, TariffWire } from "../../../core/src/tariff/model.js";
import type { MarginRuleWire } from "../../../core/src/margin/margin.js";
import type { ZoneTableWire } from "../../../core/src/places/zones.js";
import { isoWeek } from "../../../core/src/time/dates.js";

/**
 * The mock world (docs/research/mock-world-spec.md): six FICTIONAL forwarders with FCL and LCL BUY
 * tariffs (three also with airport-to-airport AIR tariffs, P1b; two also with EU road groupage and FTL,
 * P1b road), margin policies and presentation settings, built deterministically from a fixed seed so
 * `npm run mockworld:gen` reproduces the committed files byte for byte (tested). Air rates and airlines
 * are INVENTED (ASSUMPTIONS.md K28–K29); road zones are real postcode prefixes, road rates and carriers
 * INVENTED, the floater table DSV-DE-style and the fuel index the real WOB value (ASSUMPTIONS.md L64–L68).
 *
 * Every rate is a seeded draw inside a documented 2026 market band (USD per 40' unless noted; sources:
 * Drewry WCI 2026-10-15, Xeneta 2026-10-07, published FAK notices, forwarder general tariffs — see the
 * research note). Carriers, companies and people are invented; no real tariff table is copied. All of
 * it is an ASSUMPTION (ASSUMPTIONS.md section I) and is labelled SYNTHETIC in every file.
 */

export const MOCK_WORLD_SEED = 20261021;
export const MOCK_WORLD_AS_OF = "2026-10-21";

/** mulberry32 — tiny, well-known, deterministic PRNG. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seedFor(...parts: string[]): number {
  let h = MOCK_WORLD_SEED;
  for (const ch of parts.join("|")) h = Math.imul(h ^ ch.charCodeAt(0), 2654435761) >>> 0;
  return h;
}

/** A draw in [lo, hi] rounded to `step`; generated rates are whole-number decimal strings. */
function draw(rnd: () => number, lo: number, hi: number, step = 10): string {
  const steps = Math.floor((hi - lo) / step);
  return String(lo + Math.floor(rnd() * (steps + 1)) * step);
}

interface FclLane {
  origin: string;
  destination: string;
  /** USD per 40' DC band. */
  band: [number, number];
  transit: [number, number];
}

interface LclLane {
  origin: string;
  destination: string;
  /** USD per W/M band. */
  band: [number, number];
  transit: [number, number];
}

/** An airport-to-airport air lane (P1b), rated in the origin's currency. */
interface AirLane {
  origin: string;
  destination: string;
  /** N (general cargo, under 45 kg) per kg, in minor units of the lane's currency. */
  n_minor: [number, number];
  transit: [number, number];
}

/** A groupage lane (P1b road): zone → zone, its base rate per 100 kg (the 0–500 kg band) in EUR cents. */
interface LtlLane {
  origin: string;
  destination: string;
  per100kg_minor: [number, number];
  transit: [number, number];
  /** DE Maut pass-on (the destination is in DE). */
  maut: boolean;
}

/** A road carrier's groupage product: its chargeable-weight rule as written (D1) and its groupage limit. */
interface RoadCarrier {
  name: string;
  chargeable_weight: NonNullable<RateLineWire["chargeable_weight"]>;
  max_cw_kg: number;
  lanes: LtlLane[];
}

/** An FTL lane: zone → zone flat rate per truck in EUR cents (D11: no per-km pricing). */
interface FtlLane {
  origin: string;
  destination: string;
  truck_minor: [number, number];
  transit: [number, number];
}

interface RoadSpec {
  zone_tables: Record<string, ZoneTableWire>;
  /** The DE Maut pass-on: its zone table and EUR per 100 kg CW per zone (cap MAUT_CAP). */
  maut: { table: string; rates: Record<string, string> };
  groupage: RoadCarrier[];
  ftl: { carrier: string; lanes: FtlLane[] } | null;
}

interface TenantSpec {
  id: string;
  name: string;
  city: string;
  country: string;
  quote_currency: "EUR" | "USD" | "ZAR" | "BRL";
  locale: string;
  languages: string[];
  terms_ref: string;
  email_domain: string;
  carriers: string[];
  /** Local-charge currency at the tenant's own ports. */
  local_currency: "EUR" | "USD" | "ZAR" | "BRL";
  fcl: FclLane[];
  lcl: LclLane[];
  /** Fictional airlines (two per air lane) and the air lanes, rated in `air_currency` (P1b). */
  airlines: string[];
  air: AirLane[];
  air_currency?: "EUR" | "USD" | "ZAR";
  /** EU road groupage and FTL (P1b road), rated in EUR. */
  road?: RoadSpec;
  show_carriers: boolean;
}

/**
 * Road zones (P1b road R8): real postcode prefixes — DE by its 2-digit PLZ regions, NL and AT by their
 * first digit — grouped into zones by us (INVENTED groupings, ASSUMPTIONS.md L64). DE_MAUT_ZONE_2 is
 * DHL-BE's verified DE Maut zone 2 (research R14, W15); the other Maut zones complete a partition of the
 * PLZ regions Linkport serves (20–99), so a door in DE 01–19 is in no zone of its tariff at all.
 */
const DE_MAUT_ZONE_2 = {
  prefixes: ["34", "60", "61", "63", "64", "97"],
  ranges: [{ from: "26", to: "31" }, { from: "36", to: "38" }, { from: "66", to: "69" }, { from: "74", to: "77" }],
};
const DE_MAUT: ZoneTableWire = [
  { id: "MAUT-1", country: "DE", prefix_len: 2, prefixes: ["32", "33", "35", "39"], ranges: [{ from: "40", to: "59" }] },
  { id: "MAUT-2", country: "DE", prefix_len: 2, ...DE_MAUT_ZONE_2 },
  { id: "MAUT-3", country: "DE", prefix_len: 2, prefixes: ["62", "65", "98", "99"], ranges: [{ from: "20", to: "25" }, { from: "70", to: "73" }, { from: "78", to: "96" }] },
];
/** DHL-BE's DE Maut cap per shipment (verified, W15). */
const MAUT_CAP = "79.00";

/** DSV-NL factors (330 kg/m³, 1,850 kg/ldm; R1), weights up to the next 100 kg (DHL-NL 100-kg rates, R9). */
const CW_DSV_NL = { kg_per_m3: "330", kg_per_ldm: "1850", rounding: [{ step_kg: "100" }] };
/** DHL-NL's 1,750 kg/ldm (R6) with DHL-NO's tiered rounding: 10 kg up to 1,000 kg, then 100 kg (R9, W4). */
const CW_DHL_NL = { kg_per_m3: "330", kg_per_ldm: "1750", rounding: [{ up_to_kg: "1000", step_kg: "10" }, { step_kg: "100" }] };
/** DHL-NO's 333 kg/m³ (R3) with DSV-NL's 1,850 kg/ldm and DHL-NO's tiered rounding. */
const CW_INTL = { kg_per_m3: "333", kg_per_ldm: "1850", rounding: [{ up_to_kg: "1000", step_kg: "10" }, { step_kg: "100" }] };
/** Kiessling's DE domestic 150 kg/m³ (W5), no loading-metre term, whole kg (D4 default). */
const CW_DE_DOMESTIC = { kg_per_m3: "150" };

const ROAD_LINKPORT: RoadSpec = {
  zone_tables: {
    "LP-NL": [{ id: "LP-NL", country: "NL", prefix_len: 1, ranges: [{ from: "1", to: "9" }] }],
    // Linkport's DE network: west (near the border), north and centre, south. DE 01–19 (the east) is not served.
    "LP-DE": [
      { id: "LP-DE-1", country: "DE", prefix_len: 2, ranges: [{ from: "40", to: "59" }] },
      { id: "LP-DE-2", country: "DE", prefix_len: 2, ranges: [{ from: "20", to: "39" }, { from: "60", to: "69" }] },
      { id: "LP-DE-3", country: "DE", prefix_len: 2, ranges: [{ from: "70", to: "99" }] },
    ],
    "DE-MAUT": DE_MAUT,
  },
  maut: { table: "DE-MAUT", rates: { "MAUT-1": "0.30", "MAUT-2": "0.42", "MAUT-3": "0.58" } },
  groupage: [
    {
      name: "Heidewind Transport", chargeable_weight: CW_DSV_NL, max_cw_kg: 2500,
      lanes: [
        { origin: "LP-NL", destination: "LP-DE-1", per100kg_minor: [1200, 1500], transit: [1, 2], maut: true },
        { origin: "LP-NL", destination: "LP-DE-2", per100kg_minor: [1500, 1900], transit: [2, 3], maut: true },
        { origin: "LP-NL", destination: "LP-DE-3", per100kg_minor: [1800, 2300], transit: [2, 3], maut: true },
      ],
    },
    {
      name: "Kievitroad Logistics", chargeable_weight: CW_DHL_NL, max_cw_kg: 4000,
      lanes: [
        { origin: "LP-NL", destination: "LP-DE-1", per100kg_minor: [1200, 1500], transit: [1, 2], maut: true },
        { origin: "LP-NL", destination: "LP-DE-2", per100kg_minor: [1500, 1900], transit: [2, 3], maut: true },
        { origin: "LP-NL", destination: "LP-DE-3", per100kg_minor: [1800, 2300], transit: [2, 3], maut: true },
      ],
    },
  ],
  ftl: {
    carrier: "Heidewind Transport",
    lanes: [
      { origin: "LP-NL", destination: "LP-DE-1", truck_minor: [56000, 72000], transit: [1, 1] },
      { origin: "LP-NL", destination: "LP-DE-2", truck_minor: [82000, 105000], transit: [1, 2] },
      { origin: "LP-NL", destination: "LP-DE-3", truck_minor: [108000, 138000], transit: [1, 2] },
    ],
  },
};

const ROAD_ELBKAI: RoadSpec = {
  zone_tables: {
    // Elbkai collects in its own region (Hamburg, Bremen, Schleswig-Holstein, northern Lower Saxony).
    "EK-ORIGIN": [{ id: "EK-HH", country: "DE", prefix_len: 2, ranges: [{ from: "20", to: "29" }] }],
    "EK-DE": [
      { id: "EK-DE-1", country: "DE", prefix_len: 2, ranges: [{ from: "20", to: "29" }] },
      { id: "EK-DE-2", country: "DE", prefix_len: 2, ranges: [{ from: "01", to: "19" }, { from: "30", to: "39" }] },
      { id: "EK-DE-3", country: "DE", prefix_len: 2, ranges: [{ from: "40", to: "69" }] },
      { id: "EK-DE-4", country: "DE", prefix_len: 2, ranges: [{ from: "70", to: "99" }] },
    ],
    "EK-NL": [{ id: "EK-NL", country: "NL", prefix_len: 1, ranges: [{ from: "1", to: "9" }] }],
    "EK-AT": [
      { id: "EK-AT-1", country: "AT", prefix_len: 1, ranges: [{ from: "1", to: "4" }] },
      { id: "EK-AT-2", country: "AT", prefix_len: 1, ranges: [{ from: "5", to: "9" }] },
    ],
  },
  // Elbkai passes DE Maut on by its own domestic delivery zones (INVENTED rates).
  maut: { table: "EK-DE", rates: { "EK-DE-1": "0.25", "EK-DE-2": "0.48", "EK-DE-3": "0.55", "EK-DE-4": "0.75" } },
  groupage: [
    {
      name: "Moorlinde Stückgut", chargeable_weight: CW_DE_DOMESTIC, max_cw_kg: 3000,
      lanes: [
        { origin: "EK-HH", destination: "EK-DE-1", per100kg_minor: [900, 1200], transit: [1, 1], maut: true },
        { origin: "EK-HH", destination: "EK-DE-2", per100kg_minor: [1300, 1600], transit: [1, 2], maut: true },
        { origin: "EK-HH", destination: "EK-DE-3", per100kg_minor: [1400, 1800], transit: [1, 2], maut: true },
        { origin: "EK-HH", destination: "EK-DE-4", per100kg_minor: [1700, 2200], transit: [2, 2], maut: true },
      ],
    },
    {
      name: "Fleetkamp Logistik", chargeable_weight: CW_INTL, max_cw_kg: 3000,
      lanes: [
        { origin: "EK-HH", destination: "EK-NL", per100kg_minor: [1600, 2000], transit: [2, 3], maut: false },
        { origin: "EK-HH", destination: "EK-AT-1", per100kg_minor: [2100, 2600], transit: [2, 3], maut: false },
        { origin: "EK-HH", destination: "EK-AT-2", per100kg_minor: [2200, 2800], transit: [2, 3], maut: false },
      ],
    },
  ],
  ftl: null,
};

const TENANTS: TenantSpec[] = [
  {
    id: "linkport", name: "Linkport Forwarders BV", city: "Rotterdam", country: "NL", quote_currency: "EUR", locale: "nl-NL",
    languages: ["nl", "en", "de"], terms_ref: "Dutch Forwarding Conditions (FENEX-style)", email_domain: "linkport.example",
    carriers: ["Northwind Lines", "Aurora Shipping", "Meridian Container Line"], local_currency: "EUR", show_carriers: true,
    fcl: [
      { origin: "CNSHA", destination: "NLRTM", band: [2800, 4600], transit: [30, 36] },
      { origin: "CNNGB", destination: "NLRTM", band: [2800, 4600], transit: [31, 38] },
      { origin: "SGSIN", destination: "NLRTM", band: [2400, 3800], transit: [24, 29] },
      { origin: "NLRTM", destination: "USNYC", band: [2400, 3300], transit: [9, 13] },
      { origin: "NLRTM", destination: "USSAV", band: [2400, 3300], transit: [12, 16] },
    ],
    lcl: [{ origin: "CNSHA", destination: "NLRTM", band: [60, 150], transit: [34, 40] }],
    airlines: ["Polderwing Cargo", "Kestrelline Air Cargo"], air_currency: "EUR",
    air: [
      { origin: "AMS", destination: "JFK", n_minor: [380, 460], transit: [1, 2] },
      { origin: "AMS", destination: "SIN", n_minor: [420, 520], transit: [1, 2] },
    ],
    road: ROAD_LINKPORT,
  },
  {
    id: "elbkai", name: "Elbkai Spedition GmbH", city: "Hamburg", country: "DE", quote_currency: "EUR", locale: "de-DE",
    languages: ["de", "en"], terms_ref: "German Forwarders' Standard Terms (ADSp-style)", email_domain: "elbkai.example",
    carriers: ["Northwind Lines", "Hanse Ocean Carriers"], local_currency: "EUR", show_carriers: false,
    fcl: [
      { origin: "CNSHA", destination: "DEHAM", band: [2800, 4600], transit: [32, 38] },
      { origin: "CNTAO", destination: "DEHAM", band: [2900, 4700], transit: [33, 40] },
      { origin: "DEHAM", destination: "USNYC", band: [2400, 3300], transit: [10, 14] },
    ],
    lcl: [{ origin: "CNSHA", destination: "DEHAM", band: [60, 150], transit: [36, 42] }],
    airlines: [], air: [],
    road: ROAD_ELBKAI,
  },
  {
    id: "prairiegate", name: "Prairiegate Freight LLC", city: "Chicago", country: "US", quote_currency: "USD", locale: "en-US",
    languages: ["en", "es"], terms_ref: "Terms and Conditions of Service (NCBFAA-style)", email_domain: "prairiegate.example",
    carriers: ["Pacific Crest Lines", "Aurora Shipping", "Northwind Lines"], local_currency: "USD", show_carriers: true,
    fcl: [
      { origin: "CNSHA", destination: "USLAX", band: [5000, 8500], transit: [14, 18] },
      { origin: "CNSZX", destination: "USLAX", band: [5000, 8500], transit: [15, 19] },
      { origin: "NLRTM", destination: "USNYC", band: [2400, 3300], transit: [9, 13] },
    ],
    lcl: [{ origin: "CNSHA", destination: "USLAX", band: [70, 160], transit: [20, 26] }],
    airlines: ["Bluestem Air Cargo", "Cindercrest Air Freight"], air_currency: "USD",
    air: [
      { origin: "ORD", destination: "FRA", n_minor: [380, 480], transit: [1, 2] },
      { origin: "LAX", destination: "NRT", n_minor: [420, 540], transit: [1, 2] },
    ],
  },
  {
    id: "lumenstrait", name: "Lumenstrait Cargo Pte Ltd", city: "Singapore", country: "SG", quote_currency: "USD", locale: "en-SG",
    languages: ["en", "zh"], terms_ref: "Standard Trading Conditions (SLA-style)", email_domain: "lumenstrait.example",
    carriers: ["Straits Express Line", "Meridian Container Line"], local_currency: "USD", show_carriers: false,
    fcl: [
      { origin: "SGSIN", destination: "NLRTM", band: [2400, 3800], transit: [24, 29] },
      { origin: "CNSHA", destination: "SGSIN", band: [400, 900], transit: [5, 7] },
    ],
    lcl: [{ origin: "SGSIN", destination: "NLRTM", band: [55, 130], transit: [28, 34] }],
    airlines: [], air: [],
  },
  {
    id: "kopjeveld", name: "Kopjeveld Freight (Pty) Ltd", city: "Johannesburg", country: "ZA", quote_currency: "ZAR", locale: "en-ZA",
    languages: ["en"], terms_ref: "Standard Trading Terms (SAAFF-style)", email_domain: "kopjeveld.example",
    carriers: ["Cape Meridian Shipping", "Northwind Lines"], local_currency: "ZAR", show_carriers: true,
    fcl: [
      { origin: "ZADUR", destination: "NLRTM", band: [2000, 3500], transit: [21, 26] },
      { origin: "CNSHA", destination: "ZADUR", band: [1800, 3200], transit: [22, 28] },
    ],
    lcl: [{ origin: "CNSHA", destination: "ZADUR", band: [65, 140], transit: [28, 35] }],
    airlines: ["Karoowing Cargo", "Veldtwind Air Cargo"], air_currency: "ZAR",
    air: [
      { origin: "JNB", destination: "LHR", n_minor: [5500, 7000], transit: [1, 2] },
      { origin: "JNB", destination: "AMS", n_minor: [5500, 7000], transit: [1, 2] },
    ],
  },
  {
    id: "ventoleste", name: "Ventoleste Logística Internacional Ltda", city: "São Paulo", country: "BR", quote_currency: "BRL", locale: "pt-BR",
    languages: ["pt", "en", "es"], terms_ref: "Condições Gerais de Prestação de Serviços", email_domain: "ventoleste.example",
    carriers: ["Atlântico Sul Lines", "Aurora Shipping"], local_currency: "BRL", show_carriers: false,
    fcl: [
      { origin: "BRSSZ", destination: "NLRTM", band: [2300, 3000], transit: [17, 22] },
      { origin: "BRSSZ", destination: "USNYC", band: [2600, 3600], transit: [14, 19] },
    ],
    lcl: [{ origin: "BRSSZ", destination: "NLRTM", band: [70, 150], transit: [22, 28] }],
    airlines: [], air: [],
  },
];

/** Local charge levels per local currency (THC per box, ISPS per box, DOC per B/L) — 2026 bands. */
const LOCAL: Record<string, { thc: [number, number]; isps: [number, number]; doc: [number, number]; cfs: [number, number] }> = {
  EUR: { thc: [240, 330], isps: [20, 35], doc: [50, 70], cfs: [25, 35] },
  USD: { thc: [260, 360], isps: [20, 35], doc: [55, 75], cfs: [28, 38] },
  ZAR: { thc: [4200, 6000], isps: [350, 600], doc: [900, 1300], cfs: [450, 650] },
  BRL: { thc: [1300, 1800], isps: [110, 190], doc: [280, 380], cfs: [140, 200] },
};

const EQUIPMENT_RATIOS: [string, number][] = [["22G1", 0.72], ["42G1", 1], ["45G1", 1.03]];

function fclLines(t: TenantSpec, lane: FclLane, carrier: string, carrierIdx: number): RateLineWire[] {
  const rnd = prng(seedFor(t.id, "fcl", lane.origin, lane.destination, carrier));
  const base40 = Number(draw(rnd, lane.band[0], lane.band[1], 25));
  const ebs40 = 400; // Emergency bunker surcharge per 40' (2026 Hormuz context; secondary source)
  const loc = LOCAL[t.local_currency]!;
  const thc = draw(rnd, loc.thc[0], loc.thc[1], 5);
  const isps = draw(rnd, loc.isps[0], loc.isps[1], 1);
  const doc = draw(rnd, loc.doc[0], loc.doc[1], 5);
  const transit = lane.transit[0] + Math.floor(rnd() * (lane.transit[1] - lane.transit[0] + 1));
  // One carrier per tenant expires early so the world contains a realistic "rate expired" case.
  const validTo = carrierIdx === 1 && lane === t.fcl[0] ? "2026-11-15" : undefined;
  const offer = `${carrier.toUpperCase().replace(/[^A-Z]+/g, "_").replace(/^_|_$/g, "")}-FAK-Q4`;
  return EQUIPMENT_RATIOS.map(([iso, ratio]) => {
    const of = String(Math.round((base40 * ratio) / 5) * 5);
    const ebs = String(Math.round((ebs40 * (iso === "22G1" ? 0.5 : 1)) / 5) * 5);
    const charges: ChargeWire[] = [
      { id: "OF", code: "OF", description: "Ocean freight", category: "FREIGHT", basis: "PER_CONTAINER", rate: of, currency: "USD" },
      { id: "EBS", code: "EBS", description: "Emergency bunker surcharge", category: "SURCHARGE", basis: "PER_CONTAINER", rate: ebs, currency: "USD" },
      { id: "THC_O", code: "THC_O", description: "Origin terminal handling", category: "LOCAL", basis: "PER_CONTAINER", rate: thc, currency: t.local_currency },
      { id: "ISPS", code: "ISPS", description: "Port security", category: "LOCAL", basis: "PER_CONTAINER", rate: isps, currency: t.local_currency },
      { id: "DOC", code: "DOC", description: "Documentation", category: "DOCUMENT", basis: "PER_BL", rate: doc, currency: t.local_currency },
    ];
    return {
      id: `${t.id}:${lane.origin}-${lane.destination}:${offer}:${iso}`,
      offer_id: offer,
      mode: "FCL" as const,
      carrier,
      origin: { unlocode: lane.origin },
      destination: { unlocode: lane.destination },
      equipment: iso,
      priority: 0,
      ...(validTo ? { valid_to: validTo } : {}),
      transit_days: transit,
      price_kind: "BUY" as const,
      charges,
      source_ref: `${t.id}-fcl-q4.xlsx!${lane.origin}-${lane.destination}!${carrier}!${iso}`,
    };
  });
}

function lclLine(t: TenantSpec, lane: LclLane, carrier: string): RateLineWire {
  const rnd = prng(seedFor(t.id, "lcl", lane.origin, lane.destination, carrier));
  const of = draw(rnd, lane.band[0], lane.band[1], 1);
  const loc = LOCAL[t.local_currency]!;
  const cfs = draw(rnd, loc.cfs[0], loc.cfs[1], 1);
  const doc = draw(rnd, loc.doc[0], loc.doc[1], 5);
  const transit = lane.transit[0] + Math.floor(rnd() * (lane.transit[1] - lane.transit[0] + 1));
  const offer = `${carrier.toUpperCase().replace(/[^A-Z]+/g, "_").replace(/^_|_$/g, "")}-LCL-Q4`;
  return {
    id: `${t.id}:${lane.origin}-${lane.destination}:${offer}`,
    offer_id: offer,
    mode: "LCL",
    carrier,
    origin: { unlocode: lane.origin },
    destination: { unlocode: lane.destination },
    priority: 0,
    transit_days: transit,
    price_kind: "BUY",
    charges: [
      { id: "OF", code: "OF", description: "Ocean freight", category: "FREIGHT", basis: "PER_WM", rate: of, currency: "USD", min: of },
      { id: "CFS", code: "CFS", description: "CFS handling", category: "LOCAL", basis: "PER_WM", rate: cfs, currency: t.local_currency, min: cfs },
      { id: "DOC", code: "DOC", description: "Documentation", category: "DOCUMENT", basis: "PER_BL", rate: doc, currency: t.local_currency },
    ],
    source_ref: `${t.id}-lcl-q4.xlsx!${lane.origin}-${lane.destination}!${carrier}`,
  };
}

/** Air charge levels per rating currency, in minor units (INVENTED 2026 bands, ASSUMPTIONS.md K28): the
 *  freight minimum M per AWB; fuel (MYC) and security (SCC) per chargeable kg; screening (XRC) per gross
 *  kg with a per-AWB minimum; the air waybill fee (AWC) per shipment. */
type AirCurrency = NonNullable<TenantSpec["air_currency"]>;
const AIR_CHARGES: Record<AirCurrency, Record<"m" | "fuel" | "security" | "screening" | "screening_min" | "awb", [number, number]>> = {
  EUR: { m: [7500, 9500], fuel: [95, 125], security: [12, 20], screening: [5, 8], screening_min: [2500, 3500], awb: [3000, 4000] },
  USD: { m: [8500, 11000], fuel: [100, 135], security: [15, 22], screening: [6, 9], screening_min: [3000, 4000], awb: [3500, 4500] },
  ZAR: { m: [130000, 170000], fuel: [1600, 2200], security: [200, 350], screening: [100, 150], screening_min: [45000, 65000], awb: [55000, 75000] },
};
/** Q45/Q100/Q300/Q500/Q1000 as a percentage of N (INVENTED); strictly decreasing, so the rates are
 *  non-increasing as the tariff loader requires (research D5). */
const AIR_BREAKS: [string, number][] = [["45", 82], ["100", 68], ["300", 60], ["500", 55], ["1000", 50]];
/** Minor units → a 2-dp decimal string (EUR, USD and ZAR all have two decimals). */
const major = (minor: number): string => (minor / 100).toFixed(2);

function airLine(t: TenantSpec, lane: AirLane, carrier: string): RateLineWire {
  const ccy = t.air_currency!;
  const c = AIR_CHARGES[ccy];
  const rnd = prng(seedFor(t.id, "air", lane.origin, lane.destination, carrier));
  const step = ccy === "ZAR" ? 10 : 1;
  const pick = (band: [number, number], s = step) => Number(draw(rnd, band[0], band[1], s));
  const n = pick(lane.n_minor);
  const m = pick(c.m, step * 50);
  const fuel = pick(c.fuel);
  const security = pick(c.security);
  const screening = pick(c.screening);
  const screeningMin = pick(c.screening_min, step * 50);
  const awb = pick(c.awb, step * 50);
  const transit = lane.transit[0] + Math.floor(rnd() * (lane.transit[1] - lane.transit[0] + 1));
  const offer = `${carrier.toUpperCase().replace(/[^A-Z]+/g, "_").replace(/^_|_$/g, "")}-AIR-Q4`;
  const perKg = (id: string, description: string, category: ChargeWire["category"], basis: ChargeWire["basis"], rate: number): ChargeWire =>
    ({ id, code: id, description, category, basis, rate: major(rate), currency: ccy });
  return {
    id: `${t.id}:${lane.origin}-${lane.destination}:${offer}`,
    offer_id: offer,
    mode: "AIR",
    carrier,
    origin: { iata: lane.origin },
    destination: { iata: lane.destination },
    priority: 0,
    transit_days: transit,
    price_kind: "BUY",
    charges: [
      {
        ...perKg("AF", "Air freight", "FREIGHT", "PER_KG_CHARGEABLE", n),
        min: major(m),
        breaks: AIR_BREAKS.map(([min_kg, pct]) => ({ min_kg, rate: major(Math.round((n * pct) / 100)) })),
      },
      perKg("MYC", "Fuel surcharge", "SURCHARGE", "PER_KG_CHARGEABLE", fuel),
      perKg("SCC", "Security surcharge", "SURCHARGE", "PER_KG_CHARGEABLE", security),
      { ...perKg("XRC", "Security screening", "LOCAL", "PER_KG_GROSS", screening), min: major(screeningMin) },
      perKg("AWC", "Air waybill fee", "DOCUMENT", "PER_SHIPMENT", awb),
    ],
    source_ref: `${t.id}-air-q4.xlsx!${lane.origin}-${lane.destination}!${carrier}`,
  };
}

/** The diesel index series every mock road floater reads (the tenant snapshot in fuel.json). */
const FUEL_SERIES = "WOB-DE-DIESEL";
const FUEL_UNIT = "EUR/100l";

/**
 * A DSV-DE-style diesel floater on the WOB Germany diesel price with taxes, in €/100 l (research R15–R17,
 * W7): one row per +0.5 pt groupage / +1.0 pt direct. Kept from DSV-DE's published table: the edge
 * 116.18 | 116.19 (4.0 → 4.5 % groupage, 4.0 → 5.0 % direct) and the row 210.04–214.50 → 15.0 % / 26.0 %.
 * The rows between and above are spread evenly between those two edges (21 rows over 93.85 €/100 l) and
 * the published 192.14 | 192.16 gap is closed — INVENTED (ASSUMPTIONS.md L66). Exact in cents.
 */
function dsvDeFloater(product: "groupage" | "direct") {
  const start = (k: number) => 11619 + Math.round((k * 9385) / 21); // row k's lower bound, cents of €/100 l
  const cents = (c: number) => (c / 100).toFixed(2);
  const rows = [{ from: "100.00", to: "116.18", pct: "4.0" }];
  for (let k = 0; k <= 30; k++) {
    rows.push({ from: cents(start(k)), to: cents(start(k + 1) - 1), pct: (product === "groupage" ? 4.5 + 0.5 * k : 5 + k).toFixed(1) });
  }
  return { kind: "TABLE" as const, resolution: "0.01", rows };
}

const floaterCharge = (product: "groupage" | "direct"): ChargeWire => ({
  id: "FSC", code: "FSC", description: `Diesel floater (${product})`, category: "SURCHARGE", basis: "FUEL_INDEX", currency: "EUR",
  fuel: { series: FUEL_SERIES, unit: FUEL_UNIT, rule: dsvDeFloater(product) },
});

/** Groupage weight bands as a share of the lane's base rate per 100 kg (INVENTED, ASSUMPTIONS.md L65),
 *  written as a carrier writes them (whole kg, inclusive) up to the line's groupage limit. Each band's
 *  amount at its top weight is above the one below (5 → 8.4 → 17.5 → 18.6+ × base), so the band floor
 *  (R12) is always the previous band's top. */
const LTL_BANDS: [number, number | null, number][] = [[0, 500, 100], [501, 1000, 84], [1001, 2500, 70], [2501, null, 62]];

/** A road offer code from a carrier name, diacritics folded ("Moorlinde Stückgut" → "MOORLINDE_STUCKGUT"). */
const roadOffer = (carrier: string, product: string) =>
  `${carrier.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase().replace(/[^A-Z]+/g, "_").replace(/^_|_$/g, "")}-${product}-Q4`;

function ltlLine(t: TenantSpec, road: RoadSpec, carrier: RoadCarrier, lane: LtlLane): RateLineWire {
  const rnd = prng(seedFor(t.id, "ltl", lane.origin, lane.destination, carrier.name));
  const base = Number(draw(rnd, lane.per100kg_minor[0], lane.per100kg_minor[1], 5));
  const min = Number(draw(rnd, 4500, 6500, 500));
  const transit = lane.transit[0] + Math.floor(rnd() * (lane.transit[1] - lane.transit[0] + 1));
  const offer = roadOffer(carrier.name, "LTL");
  const bands = LTL_BANDS.filter(([from]) => from < carrier.max_cw_kg).map(([from, to, pct]) => ({
    from_kg: String(from), to_kg: String(Math.min(to ?? carrier.max_cw_kg, carrier.max_cw_kg)), basis: "PER_100KG" as const, rate: major(Math.round((base * pct) / 100)),
  }));
  const maut: ChargeWire[] = lane.maut
    ? [{ id: "MAUT", code: "MAUT", description: "DE toll (Maut) pass-on", category: "SURCHARGE", basis: "PER_100KG_ZONE", currency: "EUR", zone_table: road.maut.table, zone_rates: road.maut.rates, max: MAUT_CAP }]
    : [];
  return {
    id: `${t.id}:${lane.origin}-${lane.destination}:${offer}`,
    offer_id: offer,
    mode: "LTL",
    carrier: carrier.name,
    origin: { zone: lane.origin },
    destination: { zone: lane.destination },
    priority: 0,
    transit_days: transit,
    chargeable_weight: carrier.chargeable_weight,
    groupage_limits: { max_cw_kg: String(carrier.max_cw_kg) },
    price_kind: "BUY",
    charges: [
      { id: "FRT", code: "FRT", description: "Groupage freight", category: "FREIGHT", basis: "WEIGHT_BAND", currency: "EUR", min: major(min), bands },
      floaterCharge("groupage"),
      ...maut,
    ],
    source_ref: `${t.id}-road-q4.xlsx!${lane.origin}-${lane.destination}!${carrier.name}`,
  };
}

function ftlLine(t: TenantSpec, carrier: string, lane: FtlLane): RateLineWire {
  const rnd = prng(seedFor(t.id, "ftl", lane.origin, lane.destination, carrier));
  const truck = Number(draw(rnd, lane.truck_minor[0], lane.truck_minor[1], 500));
  const transit = lane.transit[0] + Math.floor(rnd() * (lane.transit[1] - lane.transit[0] + 1));
  const offer = roadOffer(carrier, "FTL");
  return {
    id: `${t.id}:${lane.origin}-${lane.destination}:${offer}`,
    offer_id: offer,
    mode: "FTL",
    carrier,
    origin: { zone: lane.origin },
    destination: { zone: lane.destination },
    priority: 0,
    transit_days: transit,
    price_kind: "BUY",
    charges: [
      { id: "TRK", code: "TRK", description: "Full truckload, zone to zone", category: "FREIGHT", basis: "PER_TRUCK", rate: major(truck), currency: "EUR" },
      floaterCharge("direct"),
    ],
    source_ref: `${t.id}-road-q4.xlsx!FTL!${lane.origin}-${lane.destination}!${carrier}`,
  };
}

function roadLines(t: TenantSpec): RateLineWire[] {
  if (!t.road) return [];
  const road = t.road;
  return [
    ...road.groupage.flatMap((c) => c.lanes.map((lane) => ltlLine(t, road, c, lane))),
    ...(road.ftl ? road.ftl.lanes.map((lane) => ftlLine(t, road.ftl!.carrier, lane)) : []),
  ];
}

const roadCarriers = (t: TenantSpec): string[] => (t.road ? [...new Set([...t.road.groupage.map((c) => c.name), ...(t.road.ftl ? [t.road.ftl.carrier] : [])])] : []);

export interface MockTenant {
  id: string;
  name: string;
  city: string;
  country: string;
  quote_currency: string;
  locale: string;
  languages: string[];
  terms_ref: string;
  signature: string;
  carrier_labels: Record<string, string>;
  max_options: number;
  quote_validity_days: number;
  /** Wire form, validated by core `loadMarginRules`. */
  margin_rules: MarginRuleWire[];
}

/** Minimum margin per LCL shipment, in each quote currency (INVENTED policy levels). */
const LCL_MIN_MARGIN: Record<string, string> = { EUR: "75", USD: "85", ZAR: "1500", BRL: "450" };
/** Minimum margin per air shipment (AWB), in each quote currency (INVENTED policy levels, K28). */
const AIR_MIN_MARGIN: Record<string, string> = { EUR: "45", USD: "50", ZAR: "850", BRL: "260" };
/** Road margin policy (INVENTED, ASSUMPTIONS.md L65, L72): markup on freight and surcharges — the toll is a
 *  surcharge like any other, and the floater is sold at its % of the sell freight (core engine), so the %
 *  a customer reads holds — and a minimum in EUR. */
const ROAD_MARGIN = { LTL: { value: "0.18", min: "35" }, FTL: { value: "0.10", min: "75" } } as const;

/** One fuel index snapshot as the tenant enters it (core FuelIndex, decimal as a string). */
export interface FuelIndexWire {
  series: string;
  value: string;
  unit: string;
  period: string;
  as_of: string;
}

export interface MockWorld {
  readme: string;
  tenants: MockTenant[];
  tariffs: Record<string, TariffWire[]>;
  fx: { base: string; rates: Record<string, string>; source: string; as_of: string };
  /** Fuel index snapshots, shared like the FX snapshot (P1b road). */
  fuel: { source: string; indices: FuelIndexWire[] };
}

export function buildMockWorld(): MockWorld {
  const tenants: MockTenant[] = [];
  const tariffs: Record<string, TariffWire[]> = {};
  for (const t of TENANTS) {
    const lines: RateLineWire[] = [];
    for (const lane of t.fcl) t.carriers.forEach((c, i) => lines.push(...fclLines(t, lane, c, i)));
    for (const lane of t.lcl) lines.push(lclLine(t, lane, t.carriers[0]!));
    for (const lane of t.air) for (const airline of t.airlines) lines.push(airLine(t, lane, airline));
    if (t.road && t.quote_currency !== "EUR") throw new Error(`mock world: road is rated in EUR, ${t.id} quotes in ${t.quote_currency}`);
    lines.push(...roadLines(t));
    tariffs[t.id] = [
      {
        id: `${t.id}-2026Q4`,
        tenant_id: t.id,
        // One version step per mode added to the same sea lines: v2 with air (P1b) or road (P1b road), v3
        // with both. A tenant that got nothing new keeps its tariff byte-identical (mock-world.test.ts pins it).
        version: `2026-Q4-v${1 + (t.air.length > 0 ? 1 : 0) + (t.road ? 1 : 0)}`,
        source: { kind: "mock-world", ref: `examples/mock-world/tariffs/${t.id}.json` },
        valid_from: "2026-10-01",
        valid_to: "2026-12-31",
        port_groups: {},
        ...(t.road ? { zone_tables: t.road.zone_tables } : {}),
        lines,
      },
    ];
    tenants.push({
      id: t.id,
      name: t.name,
      city: t.city,
      country: t.country,
      quote_currency: t.quote_currency,
      locale: t.locale,
      languages: t.languages,
      terms_ref: t.terms_ref,
      signature: `${t.name}\nPricing desk · ${t.city}\nquotes@${t.email_domain}`,
      carrier_labels: t.show_carriers ? Object.fromEntries([...t.carriers, ...t.airlines, ...roadCarriers(t)].map((c) => [c, c])) : {},
      max_options: 3,
      quote_validity_days: 14,
      margin_rules: [
        { id: `${t.id}-fcl-default`, match: { mode: "FCL" }, kind: "MARKUP_ON_BUY", value: "0.10", applies_to: ["FREIGHT", "SURCHARGE"], priority: 0 },
        {
          id: `${t.id}-lcl-default`, match: { mode: "LCL" }, kind: "GROSS_MARGIN", value: "0.15", applies_to: "ALL", priority: 0,
          min_margin: { amount: LCL_MIN_MARGIN[t.quote_currency]!, currency: t.quote_currency },
        },
        {
          id: `${t.id}-air-default`, match: { mode: "AIR" }, kind: "MARKUP_ON_BUY", value: "0.12", applies_to: ["FREIGHT", "SURCHARGE"], priority: 0,
          min_margin: { amount: AIR_MIN_MARGIN[t.quote_currency]!, currency: t.quote_currency },
        },
        // Road (P1b road R8): mode-only matches — a country end never matches a door key ("DE-60311").
        ...(t.road ? (["LTL", ...(t.road.ftl ? ["FTL" as const] : [])] as const).map((mode) => ({
          id: `${t.id}-${mode.toLowerCase()}-default`, match: { mode }, kind: "MARKUP_ON_BUY" as const, value: ROAD_MARGIN[mode].value,
          applies_to: ["FREIGHT" as const, "SURCHARGE" as const], priority: 0, min_margin: { amount: ROAD_MARGIN[mode].min, currency: "EUR" },
        })) : []),
      ],
    });
  }
  return {
    readme:
      "SYNTHETIC DATA — fictional companies, carriers, people and rates generated by packages/agents/src/mock-world/build.ts " +
      `(seed ${MOCK_WORLD_SEED}). Not real tariffs. See NOTICE.md for attributions.`,
    tenants,
    tariffs,
    fx: {
      base: "EUR",
      // ECB euro foreign exchange reference rates, 21 October 2026 (unmodified; information only).
      rates: { EUR: "1", USD: "1.1234", GBP: "0.83825", CNY: "7.4999", SGD: "1.4348", ZAR: "18.393", BRL: "5.6432", HKD: "8.8155", INR: "106.1265" },
      source: "ECB euro foreign exchange reference rates",
      as_of: MOCK_WORLD_AS_OF,
    },
    fuel: {
      source:
        "European Commission Weekly Oil Bulletin, prices with taxes, Germany, automotive gas oil (diesel), sheet of 23 Nov 2026: " +
        "2,125 €/1000 l = 212.50 €/100 l (real; research R15, W7). Re-dated to the mock world's pinned date " +
        `${MOCK_WORLD_AS_OF}, its period that date's ISO week, so every mock-world quote prices on one date; the value is unchanged (ASSUMPTIONS.md L67).`,
      indices: [{ series: FUEL_SERIES, value: "212.50", unit: FUEL_UNIT, period: isoWeek(MOCK_WORLD_AS_OF), as_of: MOCK_WORLD_AS_OF }],
    },
  };
}
