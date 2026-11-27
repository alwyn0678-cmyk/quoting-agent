import { describe, expect, it } from "vitest";
import { matchOffers } from "../../../core/src/tariff/matcher.js";
import { loadTariff } from "../../../core/src/tariff/model.js";
import type { FuelRuleWire } from "../../../core/src/pricing/fuel.js";
import { codesOf, importSheets } from "../testing/import.js";
import { scoreLines, type ExpectedLine } from "../testing/score.js";
import type { CellSpec, SheetSpec } from "../testing/workbook.js";

/**
 * Golden sheet G07 (research golden set, WGR shape): `elbkai-groupage-de.xlsx`, carrier Moorlinde
 * Stückgut. Sheet "Tarif": a "bis kg" × Zone 1–4 matrix with upper bounds only and decimal commas (the
 * first three bands equal, a de facto minimum). Sheet "Zonen": PLZ-2 lists and ranges ("20-25; 27; 29").
 * Sheet "Bedingungen": the chargeable-weight rule, "zzgl. Dieselzuschlag gemäß Floater" and the pallet
 * rule. Rates are invented. It must map to the zone table EK-DE (4 zones, prefix_len 2) plus the origin
 * zone EK-HH and 4 LTL lines EK-HH → EK-DE-n, each with one WEIGHT_BAND PER_SHIPMENT charge of 14 bands
 * [0–30] … [2501–3000], max_cw_kg 3000 and a FUEL_INDEX charge on the tenant's fuel rule; it must raise
 * INGEST_NOTE_IGNORED for the pallet rule, and INGEST_SUBJECT_TO_UNRESOLVED when the tenant has no rule.
 */

const UPPERS = [30, 50, 75, 100, 150, 200, 300, 500, 750, 1000, 1500, 2000, 2500, 3000];
//                  Zone 1     Zone 2     Zone 3     Zone 4
const RATES: CellSpec[][] = [
  ["30,57", "33,10", "35,90", "39,40"],
  ["30,57", "33,10", "35,90", "39,40"],
  ["30,57", "33,10", "35,90", "39,40"],
  ["34,20", "37,40", "40,60", "44,70"],
  ["41,80", "45,90", "49,80", "54,90"],
  ["48,90", "53,80", "58,40", "64,40"],
  ["62,40", "68,70", "74,60", "82,30"],
  ["88,10", "97,20", "105,50", "116,40"],
  ["118,30", "130,50", "141,70", "156,40"],
  [145.6, "160,70", "174,50", "192,60"], // a stored number: read without the locale
  ["196,80", "217,30", "236,00", "260,50"],
  ["243,50", "268,90", "292,10", "322,40"],
  ["289,90", "320,20", "347,90", "384,00"],
  ["334,10", "369,00", "401,00", "442,60"],
];

export const G07_SHEETS: SheetSpec[] = [
  {
    name: "Tarif",
    rows: [
      ["Moorlinde Stückgut – Stückguttarif ab Hamburg (PLZ 20–29), EUR je Sendung"],
      ["gültig vom 01.12.2026 bis 31.03.2027"],
      [],
      ["bis kg", "Zone 1", "Zone 2", "Zone 3", "Zone 4"],
      ...UPPERS.map((kg, i) => [kg, ...RATES[i]!]),
    ],
  },
  {
    name: "Zonen",
    rows: [
      ["Zone", "PLZ (2-stellig)"],
      ["Zone 1", "20-25; 27; 29"],
      ["Zone 2", "26; 28; 30-39"],
      ["Zone 3", "40-59"],
      ["Zone 4", "01-19; 60-99"],
    ],
  },
  {
    name: "Bedingungen",
    rows: [
      ["Frachtpflichtiges Gewicht: 1 m³ = 150 kg, mindestens das tatsächliche Gewicht"],
      ["zzgl. Dieselzuschlag gemäß Floater"],
      ["je Palette 25 kg zusätzliches Gewicht"],
    ],
  },
];

export const G07_MAPPING = `
mapping: elbkai/moorlinde-groupage
version: 1
match: { file: [xlsx], sheet: "^Tarif$", header_contains: ["bis kg"] }
tariff:
  id: elbkai-ltl-moorlinde
  mode: LTL
  price_kind: BUY
  carrier: { const: Moorlinde Stückgut }
  currency: { const: EUR }
  validity:
    from: { cell: A2, pattern: "vom (\\\\S+)", date: [DMY] }
    to: { cell: A2, pattern: "bis (\\\\S+)", date: [DMY] }
  origin: { const: EK-HH }
  line:
    chargeable_weight: { kg_per_m3: "150" }
    groupage_limits: { max_cw_kg: "3000" }
    sources: ["Bedingungen!A1"]
tables:
  - sheet: Tarif
    layout: matrix
    header_rows: [4]
    data: { start_row: 5, stop: { blank_rows: 1 } }
    bands:
      weight: { header: bis kg }
      ranges: upper_only
      lines: { Zone 1: EK-DE-1, Zone 2: EK-DE-2, Zone 3: EK-DE-3, Zone 4: EK-DE-4 }
      end: destination
      basis: PER_SHIPMENT
      charge: { code: FRT, category: FREIGHT, basis: WEIGHT_BAND, description: Groupage freight }
constants:
  - { code: FSC, category: SURCHARGE, basis: FUEL_INDEX, currency: EUR, fuel_rule: moorlinde-diesel, description: Diesel floater, source: "Bedingungen!A2" }
numbers: { decimal: ",", thousands: "." }
zones:
  - { table: EK-ORIGIN, const: [{ id: EK-HH, country: DE, prefix_len: 2, ranges: [{ from: "20", to: "29" }] }] }
  - { table: EK-DE, sheet: Zonen, layout: rows, label: A, prefixes: B, start_row: 2, country: DE, prefix_len: 2,
      ids: { Zone 1: EK-DE-1, Zone 2: EK-DE-2, Zone 3: EK-DE-3, Zone 4: EK-DE-4 } }
notes: [{ sheet: Bedingungen }]
ignore_cells:
  - { sheet: Tarif, range: A1, reason: title }
  - { sheet: Zonen, range: A1:B1, reason: column headings }
`;

const FUEL: FuelRuleWire = {
  series: "WOB-DE-DIESEL", unit: "EUR/100l",
  rule: { kind: "TABLE", resolution: "0.01", rows: [{ from: "100.00", to: "199.99", pct: "10.0" }, { from: "200.00", pct: "15.0" }] },
};
export const G07_CATALOG = { charge_codes: ["FRT", "FSC"], fuel_rules: { "moorlinde-diesel": FUEL } };

/** The canonical lines, written out by hand. */
const BOUNDS: [string, string][] = [
  ["0", "30"], ["31", "50"], ["51", "75"], ["76", "100"], ["101", "150"], ["151", "200"], ["201", "300"],
  ["301", "500"], ["501", "750"], ["751", "1000"], ["1001", "1500"], ["1501", "2000"], ["2001", "2500"], ["2501", "3000"],
];
const ZONE_RATES: Record<string, string[]> = {
  "EK-DE-1": ["30.57", "30.57", "30.57", "34.20", "41.80", "48.90", "62.40", "88.10", "118.30", "145.60", "196.80", "243.50", "289.90", "334.10"],
  "EK-DE-2": ["33.10", "33.10", "33.10", "37.40", "45.90", "53.80", "68.70", "97.20", "130.50", "160.70", "217.30", "268.90", "320.20", "369.00"],
  "EK-DE-3": ["35.90", "35.90", "35.90", "40.60", "49.80", "58.40", "74.60", "105.50", "141.70", "174.50", "236.00", "292.10", "347.90", "401.00"],
  "EK-DE-4": ["39.40", "39.40", "39.40", "44.70", "54.90", "64.40", "82.30", "116.40", "156.40", "192.60", "260.50", "322.40", "384.00", "442.60"],
};
const ltl = (zone: string, withFuel = true): ExpectedLine => ({
  mode: "LTL", carrier: "Moorlinde Stückgut", origin: { zone: "EK-HH" }, destination: { zone }, price_kind: "BUY",
  valid_from: "2026-12-01", valid_to: "2027-03-31",
  charges: [
    { code: "FRT", basis: "WEIGHT_BAND", currency: "EUR", bands: BOUNDS.map(([from_kg, to_kg], i) => ({ from_kg, to_kg, basis: "PER_SHIPMENT", rate: ZONE_RATES[zone]![i]! })) },
    ...(withFuel ? [{ code: "FSC", basis: "FUEL_INDEX", currency: "EUR" }] : []),
  ],
});
export const G07_EXPECTED: ExpectedLine[] = ["EK-DE-1", "EK-DE-2", "EK-DE-3", "EK-DE-4"].map((z) => ltl(z));

describe("G07 elbkai-groupage-de.xlsx — the German groupage tariff with its zones sheet", () => {
  it("maps to 4 LTL lines EK-HH → EK-DE-n with 14 contiguous bands each, precision = recall = 100 %", async () => {
    const r = await importSheets(G07_SHEETS, G07_MAPPING, { catalog: G07_CATALOG, fileName: "elbkai-groupage-de.xlsx" });
    expect(r.tariffs).toHaveLength(1);
    expect(scoreLines(G07_EXPECTED, r.tariffs)).toEqual({ precision: 1, recall: 1, missing: [], unexpected: [] });
    const l = r.tariffs[0]!.lines[0]!;
    expect([l.chargeable_weight, l.groupage_limits]).toEqual([{ kg_per_m3: "150" }, { max_cw_kg: "3000" }]);
    expect(l.charges.find((c) => c.code === "FSC")!.fuel).toEqual(FUEL);
  });

  it("builds the zone table EK-DE from the Zonen sheet (4 zones, prefix_len 2) and the origin zone EK-HH", async () => {
    const r = await importSheets(G07_SHEETS, G07_MAPPING, { catalog: G07_CATALOG });
    expect(r.tariffs[0]!.zone_tables).toEqual({
      "EK-ORIGIN": [{ id: "EK-HH", country: "DE", prefix_len: 2, ranges: [{ from: "20", to: "29" }] }],
      "EK-DE": [
        { id: "EK-DE-1", country: "DE", prefix_len: 2, prefixes: ["27", "29"], ranges: [{ from: "20", to: "25" }] },
        { id: "EK-DE-2", country: "DE", prefix_len: 2, prefixes: ["26", "28"], ranges: [{ from: "30", to: "39" }] },
        { id: "EK-DE-3", country: "DE", prefix_len: 2, ranges: [{ from: "40", to: "59" }] },
        { id: "EK-DE-4", country: "DE", prefix_len: 2, ranges: [{ from: "01", to: "19" }, { from: "60", to: "99" }] },
      ],
    });
  });

  it("raises exactly the planted code: the pallet rule is a note nothing uses", async () => {
    const r = await importSheets(G07_SHEETS, G07_MAPPING, { catalog: G07_CATALOG });
    expect(codesOf(r)).toEqual(["INGEST_NOTE_IGNORED @Bedingungen!A3"]);
  });

  it("with no fuel rule in the tenant's catalogue, the floater note is subject to, unresolved (blocking)", async () => {
    const r = await importSheets(G07_SHEETS, G07_MAPPING, { catalog: { charge_codes: ["FRT", "FSC"] } });
    expect(codesOf(r)).toEqual(["INGEST_NOTE_IGNORED @Bedingungen!A3", "INGEST_SUBJECT_TO_UNRESOLVED @Bedingungen!A2"]);
    expect(r.issues.find((i) => i.code === "INGEST_SUBJECT_TO_UNRESOLVED")!.severity).toBe("block");
    expect(scoreLines(["EK-DE-1", "EK-DE-2", "EK-DE-3", "EK-DE-4"].map((z) => ltl(z, false)), r.tariffs).recall).toBe(1);
  });

  it("reconciles: 14 band rows, each mapped to the 4 zone lines", async () => {
    const r = await importSheets(G07_SHEETS, G07_MAPPING, { catalog: G07_CATALOG });
    expect(r.reconciliation).toEqual([{
      sheet: "Tarif", table: 1, data_rows: 14, mapped: 14, skipped: 0, rejected: 0, lines: 4,
      skipped_by_reason: {}, rejected_by_code: {}, balanced: true,
    }]);
    expect(r.rows.every((o) => o.status === "MAPPED" && o.lines.length === 4)).toBe(true);
  });

  it("the imported tariff prices: a Hamburg → Munich door matches the EK-HH → EK-DE-4 line", async () => {
    const r = await importSheets(G07_SHEETS, G07_MAPPING, { catalog: G07_CATALOG });
    const loaded = loadTariff(r.tariffs[0]);
    if (!loaded.ok) throw new Error(loaded.errors.join("; "));
    const m = matchOffers([loaded.tariff], { mode: "LTL", origin: "DE-20095", destination: "DE-80331", equipment: [], as_of: "2026-12-02", pricing_date: "2026-12-02" });
    expect(m.kind === "matched" && m.offers.map((o) => o.lines[0]!.line.destination)).toEqual([{ zone: "EK-DE-4" }]);
    expect(r.lines.find((p) => p.line_id === loaded.tariff.lines[3]!.id)!.cell).toBe("Tarif!E4");
  });
});
