import type { CellSpec } from "../workbook.js";
import { pick, rng, table, written, type GoldenLine, type GoldenSheet } from "./kit.js";

/**
 * G08 `elbkai-groupage-per100kg.xlsx` (research golden set; zones as rows; R27). Carrier Fleetkamp Logistik.
 * Rows DE-1, DE-2, PL-1, PL-2; columns "1–100", "101–200", "201–500", "502–1000", "1001–2500" (EUR per 100 kg),
 * "Min EUR", "Maut %". As sent, the loader's band-gap error at 501 kg on every line (blocking, with the cell);
 * G08b (`sheet-b.xlsx`, the carrier's corrected sheet, read by the mapping's version 4): 4 LTL lines with
 * PER_100KG bands and a minimum, and a toll PCT_OF the freight. Rates INVENTED (seeded).
 */

const ZONES = [["DE-1", "FK-DE-1"], ["DE-2", "FK-DE-2"], ["PL-1", "FK-PL-1"], ["PL-2", "FK-PL-2"]] as const;
const SENT = ["1–100", "101–200", "201–500", "502–1000", "1001–2500"];
const FIXED = ["1–100", "101–200", "201–500", "501–1000", "1001–2500"];
const BOUNDS: [string, string][] = [["0", "100"], ["101", "200"], ["201", "500"], ["501", "1000"], ["1001", "2500"]];

const r = rng(8);
/** Cents per 100 kg (falling with weight), the minimum in cents, the toll in tenths of a percent. */
const RATES = ZONES.map(([label]) => {
  let rate = pick(r, 1300, 2100, 10);
  const bands = [rate];
  for (let i = 0; i < 4; i++) bands.push((rate -= pick(r, 90, 220, 10)));
  return { bands, min: pick(r, 40, 65, 5) * 100, toll: label.startsWith("DE") ? 82 : 65 };
});

const sheet = (bands: string[]): CellSpec[][] => [
  ["Fleetkamp Logistik – Stückguttarif ab Hamburg (PLZ 20–29), Preise in EUR je 100 kg frachtpflichtiges Gewicht"],
  ["gültig vom 01.12.2026 bis 31.03.2027"],
  [],
  ["Zone", ...bands, "Min EUR", "Maut %"],
  ...ZONES.map(([label], i): CellSpec[] => [label, ...RATES[i]!.bands.map((b) => written(b, "de")), written(RATES[i]!.min, "de"), `${Math.trunc(RATES[i]!.toll / 10)},${RATES[i]!.toll % 10}`]),
  [],
  ["Frachtpflichtiges Gewicht: 1 m³ = 200 kg, 1 Lademeter = 1.500 kg; Höchstgewicht 2.500 kg je Sendung"],
];

const mapping = (version: number, bands: string[]) => `# Fleetkamp Logistik's groupage tariff per 100 kg, zones as rows (golden sheet G08${version === 4 ? "b: the carrier's corrected sheet" : ""}).
mapping: elbkai/fleetkamp-per100kg
# v3 / v4 (P2a final review): v1 / v2 with the conditions cell the line constants come from, as confirmed.
version: ${version}
match: { file: [xlsx], sheet: "^Tarif$", header_contains: [Zone, Min EUR, Maut %] }
tariff:
  id: elbkai-ltl-fleetkamp
  mode: LTL
  price_kind: BUY
  carrier: { const: Fleetkamp Logistik }
  currency: { const: EUR }
  validity:
    from: { cell: A2, pattern: "vom (\\\\S+)", date: [DMY] }
    to: { cell: A2, pattern: "bis (\\\\S+)", date: [DMY] }
  origin: { const: FK-HH }
  line:
    chargeable_weight: { kg_per_m3: "200", kg_per_ldm: "1500" }
    groupage_limits: { max_cw_kg: "2500" }
    sources: ["A10"]
tables:
  - sheet: Tarif
    header_rows: [4]
    data: { start_row: 5, stop: { blank_rows: 1 } }
    columns: { destination: { header: Zone, parse: place } }
    band_columns:
      columns: ${JSON.stringify(bands)}
      basis: PER_100KG
      min: { header: Min EUR }
      from_zero: true
      charge: { code: FRT, category: FREIGHT, basis: WEIGHT_BAND, description: Groupage freight }
    charges:
      - { header: Maut %, code: MAUT, category: SURCHARGE, basis: PCT_OF, percent_of: [FRT], description: Toll (Maut) }
numbers: { decimal: ",", thousands: "." }
places: { aliases: { DE-1: FK-DE-1, DE-2: FK-DE-2, PL-1: FK-PL-1, PL-2: FK-PL-2 } }
zones:
  - { table: FK-ORIGIN, const: [{ id: FK-HH, country: DE, prefix_len: 2, ranges: [{ from: "20", to: "29" }] }] }
  - { table: FK-DE, const: [{ id: FK-DE-1, country: DE, prefix_len: 2, ranges: [{ from: "30", to: "59" }] }, { id: FK-DE-2, country: DE, prefix_len: 2, ranges: [{ from: "01", to: "19" }, { from: "60", to: "99" }] }] }
  - { table: FK-PL, const: [{ id: FK-PL-1, country: PL, prefix_len: 2, ranges: [{ from: "00", to: "49" }] }, { id: FK-PL-2, country: PL, prefix_len: 2, ranges: [{ from: "50", to: "99" }] }] }
ignore_cells: [{ sheet: Tarif, range: A1, reason: title }]
confirmed_sources:
  "Tarif!A10": { text: "Frachtpflichtiges Gewicht: 1 m³ = 200 kg, 1 Lademeter = 1.500 kg; Höchstgewicht 2.500 kg je Sendung", sha256: a5a891b2a5884a1433ca9606e2884ccc7b3713c6f90ac5d43137ca33f1f128ec }
`;

const lines: GoldenLine[] = ZONES.map(([, zone], i) => ({
  mode: "LTL", carrier: "Fleetkamp Logistik", origin: { zone: "FK-HH" }, destination: { zone }, price_kind: "BUY" as const,
  valid_from: "2026-12-01", valid_to: "2027-03-31",
  charges: [
    { code: "FRT", basis: "WEIGHT_BAND", currency: "EUR", min: String(RATES[i]!.min / 100), bands: BOUNDS.map(([from_kg, to_kg], k) => ({ from_kg, to_kg, basis: "PER_100KG", rate: String(RATES[i]!.bands[k]! / 100) })) },
    { code: "MAUT", basis: "PCT_OF", currency: "EUR", rate: String(RATES[i]!.toll / 1000) },
  ],
}));

const RECON = [table("Tarif", 1, { data_rows: 4, mapped: 4, lines: 4 })];

export const G08: GoldenSheet = {
  id: "G08",
  title: "Groupage per 100 kg, zones as rows, a band gap the loader names",
  source_name: "elbkai-groupage-per100kg.xlsx",
  quirks: "zones as rows, weight bands across the header (\"1–100\" … \"1001–2500\", EUR per 100 kg) with a gap between 500 and 502 kg (R27), a minimum column, a toll as a percentage of freight (\"Maut %\")",
  tenant: "elbkai",
  as_of: "2026-11-27",
  catalog: { charge_codes: ["FRT", "MAUT"] },
  files: [
    { name: "sheet.xlsx", kind: "xlsx", sheets: [{ name: "Tarif", rows: sheet(SENT) }] },
    { name: "sheet-b.xlsx", kind: "xlsx", sheets: [{ name: "Tarif", rows: sheet(FIXED) }] },
  ],
  mappings: { "mapping.yaml": mapping(3, SENT), "mapping-b.yaml": mapping(4, FIXED) },
  lines,
  runs: [
    {
      name: "G08 as sent: the band gap at 501 kg withholds the tariff",
      file: "sheet.xlsx", mapping: "mapping.yaml",
      expect: { status: "blocked", codes: [...[5, 6, 7, 8].map((row) => `INGEST_LOADER_ERROR @Tarif!B${row}`), "INGEST_NO_LINES"], reconciliation: RECON, lines: "none" },
    },
    {
      name: "G08b, the gap fixed (mapping version 4)",
      file: "sheet-b.xlsx", mapping: "mapping-b.yaml",
      expect: { status: "ready", codes: [], reconciliation: RECON, lines: "canonical" },
    },
  ],
};
