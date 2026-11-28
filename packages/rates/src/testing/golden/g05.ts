import type { CellSpec } from "../workbook.js";
import { pick, rng, table, written, type GoldenLine, type GoldenSheet } from "./kit.js";

/**
 * G05 `lumenstrait-airline-gcr.xlsx` (research golden set; UZ-GCR shape; M4 M10 M12 M14 M16). Carrier
 * Kestrelline Air Cargo. Title "rates in USD — valid from 01.12.2026" (no end date). Columns № · Direction
 * ("Singapore-Frankfurt", with a typo) · IATA ("FRA/HHN", "LHR/LGW", "AMS", "PVG/SHA") · MIN · NORM · + 45 kg …
 * + 1000 kg, decimal commas; notes "USD 0.95/kg (MYC) on actual gross weight", "USD 0.12/kg (SCC)", "USD 25.00
 * (AWC) per AWB". With the reviewer's valid_to 2027-01-31: 7 AIR lines from SIN (the 4 rows split per airport),
 * freight N/M/Q-breaks 45/100/300/500/1000 plus the confirmed constants MYC, SCC, AWC. Raises INGEST_UFN (the
 * mapping reads the sheet's missing end as until further notice); row 4 has +500 2,10 > +300 2,05, so the
 * loader reports "break rates are not monotonic" with the cell — `sheet-fixed.xlsx` is the same sheet with that
 * cell corrected, for the lines; `sheet-changed.xlsx` is the corrected sheet with the MYC note raised to USD 1.45/kg
 * — the mapping's constant still says 0.95, so the note no longer reads as confirmed (INGEST_CONSTANT_SOURCE_CHANGED).
 * Rates INVENTED (seeded).
 */

const ROWS = [["Singapore-Frankfurt", ["FRA", "HHN"]], ["Singapore-London", ["LHR", "LGW"]], ["Singapore-Amsterdam", ["AMS"]], ["Singapore-Shangai", ["PVG", "SHA"]]] as const;
const r = rng(5);
/** Cents: MIN, NORM and the five breaks, falling. */
const RATES = ROWS.map(() => {
  const min = pick(r, 70, 95, 5) * 100;
  let rate = pick(r, 400, 520, 5);
  const scale = [rate];
  for (let i = 0; i < 5; i++) scale.push((rate -= pick(r, 15, 60, 5)));
  return { min, normal: scale[0]!, breaks: scale.slice(1) };
});
// Row 4 as the airline sent it: +300 2,05 and +500 2,10 (not monotonic); the fixed sheet has +500 1,98.
RATES[3]!.breaks[2] = 205;
RATES[3]!.breaks[3] = 210;
RATES[3]!.breaks[4] = Math.min(RATES[3]!.breaks[4]!, 190);
RATES[3]!.breaks[1] = Math.max(RATES[3]!.breaks[1]!, 230);
RATES[3]!.breaks[0] = Math.max(RATES[3]!.breaks[0]!, RATES[3]!.breaks[1]! + 20);
RATES[3]!.normal = Math.max(RATES[3]!.normal, RATES[3]!.breaks[0]! + 30);
const FIXED_500 = 198;

const MYC_NOTE = (rate: string) => `USD ${rate}/kg (MYC) — fuel surcharge, calculated and payable on the actual cargo gross weight`;

const sheet = (fixed: boolean, myc = "0.95"): CellSpec[][] => [
  ["Kestrelline Air Cargo — General cargo rates ex Singapore (SIN), rates in USD — valid from 01.12.2026"],
  [],
  ["№", "Direction", "IATA", "MIN", "NORM", "+ 45 kg", "+ 100 kg", "+ 300 kg", "+ 500 kg", "+ 1000 kg"],
  ...ROWS.map(([direction, airports], i): CellSpec[] => {
    const x = RATES[i]!;
    const breaks = x.breaks.map((b, k) => (fixed && i === 3 && k === 3 ? FIXED_500 : b));
    return [i + 1, direction, airports.join("/"), written(x.min, "comma"), written(x.normal, "comma"), ...breaks.map((b) => written(b, "comma"))];
  }),
  [],
  ["Notes:"],
  [MYC_NOTE(myc)],
  ["USD 0.12/kg (SCC) — security surcharge"],
  ["USD 25.00 (AWC) — documentation fee per one Air Waybill"],
];

const MAPPING = `# Kestrelline Air Cargo's published general cargo rates ex SIN, as Lumenstrait receives them (golden sheet G05).
mapping: lumenstrait/kestrelline-gcr
# v2 (P2a final review): the note cells MYC, SCC and AWC come from, as confirmed (confirmed_sources).
version: 2
match: { file: [xlsx], sheet: "^GCR$", header_contains: [IATA, MIN, NORM] }
tariff:
  id: lumenstrait-kestrelline-gcr
  mode: AIR
  price_kind: BUY
  carrier: { const: Kestrelline Air Cargo }
  currency: { cell: A1, pattern: "rates in ([A-Z]{3})" }
  validity:
    from: { cell: A1, pattern: "valid from (\\\\S+)", date: [DMY] }
    # The sheet states a start and no end (UZ-GCR): confirmed as open-ended, so a reviewer types the end date.
    to: { const: until further notice }
  origin: { const: SIN }
tables:
  - sheet: GCR
    header_rows: [3]
    data: { start_row: 4, stop: { blank_rows: 1 } }
    ignore_columns: [{ header: "№", reason: row number }, { header: Direction, reason: city names (the IATA column decides) }]
    columns: { destination: { header: IATA, parse: place, split: "/" } }
    breaks:
      normal: { header: NORM }
      min: { header: MIN }
      columns: ["+ 45 kg", "+ 100 kg", "+ 300 kg", "+ 500 kg", "+ 1000 kg"]
      charge: { code: FRT, category: FREIGHT, basis: PER_KG_CHARGEABLE, description: Air freight }
constants:
  - { code: MYC, category: SURCHARGE, basis: PER_KG_GROSS, rate: "0.95", currency: USD, description: Fuel surcharge, source: "GCR!A10" }
  - { code: SCC, category: SURCHARGE, basis: PER_KG_CHARGEABLE, rate: "0.12", currency: USD, description: Security surcharge, source: "GCR!A11" }
  - { code: AWC, category: DOCUMENT, basis: PER_SHIPMENT, rate: "25.00", currency: USD, description: Air waybill fee, source: "GCR!A12" }
numbers: { decimal: ",", thousands: "" }
notes: [{ sheet: GCR, range: A10:A12 }]
ignore_cells: [{ sheet: GCR, range: A9, reason: heading }]
confirmed_sources:
  "GCR!A10": { text: "USD 0.95/kg (MYC) — fuel surcharge, calculated and payable on the actual cargo gross weight", sha256: 37a66ac83fdeeb9a1950668bae741c4dd41d30a6b172b1de785d91f530eb3384 }
  "GCR!A11": { text: "USD 0.12/kg (SCC) — security surcharge", sha256: 1a2ba766c8970ba9c15b92b01badb0f1a693a2385aa4975627a2f5b6510aae78 }
  "GCR!A12": { text: "USD 25.00 (AWC) — documentation fee per one Air Waybill", sha256: 9a49c3f603a267bb2efc1f180f5dbd751fdf03b228a0bd00b080d01c27e1aefa }
`;

const MINS = ["45", "100", "300", "500", "1000"];
const lines: GoldenLine[] = ROWS.flatMap(([, airports], i) => airports.map((dest) => {
  const x = RATES[i]!;
  const breaks = x.breaks.map((b, k) => (i === 3 && k === 3 ? FIXED_500 : b));
  return {
    mode: "AIR", carrier: "Kestrelline Air Cargo", origin: { iata: "SIN" }, destination: { iata: dest }, price_kind: "BUY" as const,
    valid_from: "2026-12-01", valid_to: "2027-01-31",
    charges: [
      { code: "FRT", basis: "PER_KG_CHARGEABLE", currency: "USD", rate: String(x.normal / 100), min: String(x.min / 100), breaks: breaks.map((b, k) => ({ min_kg: MINS[k]!, rate: String(b / 100) })) },
      { code: "MYC", basis: "PER_KG_GROSS", currency: "USD", rate: "0.95" },
      { code: "SCC", basis: "PER_KG_CHARGEABLE", currency: "USD", rate: "0.12" },
      { code: "AWC", basis: "PER_SHIPMENT", currency: "USD", rate: "25" },
    ],
  };
}));

const RECON = [table("GCR", 1, { data_rows: 4, mapped: 4, lines: 7 })];

export const G05: GoldenSheet = {
  id: "G05",
  title: "Airline published general cargo rates, weight breaks in the header, no end date",
  source_name: "lumenstrait-airline-gcr.xlsx",
  quirks: "UZ-GCR shape: currency and start date only in the title, city-pair directions with a typo, several airports per cell (\"FRA/HHN\"), decimal commas, breaks in the header (\"+ 45 kg\"), surcharges only in notes, one non-monotonic break (+500 above +300)",
  tenant: "lumenstrait",
  as_of: "2026-11-27",
  catalog: { charge_codes: ["FRT", "MYC", "SCC", "AWC"] },
  files: [
    { name: "sheet.xlsx", kind: "xlsx", sheets: [{ name: "GCR", rows: sheet(false) }] },
    { name: "sheet-fixed.xlsx", kind: "xlsx", sheets: [{ name: "GCR", rows: sheet(true) }] },
    { name: "sheet-changed.xlsx", kind: "xlsx", sheets: [{ name: "GCR", rows: sheet(true, "1.45") }] },
  ],
  mappings: { "mapping.yaml": MAPPING },
  lines,
  runs: [
    {
      name: "as sent, with the reviewer's valid_to 2027-01-31: the non-monotonic row withholds the tariff",
      file: "sheet.xlsx", mapping: "mapping.yaml", reviewer: { valid_to: "2027-01-31" },
      expect: {
        status: "blocked", preview_status: "blocked",
        codes: ["INGEST_UFN @mapping:valid_to", "INGEST_LOADER_ERROR @GCR!E7", "INGEST_LOADER_ERROR @GCR!E7", "INGEST_NO_LINES"],
        reconciliation: RECON, lines: "none",
      },
    },
    {
      name: "the +500 break corrected, with the reviewer's valid_to 2027-01-31",
      file: "sheet-fixed.xlsx", mapping: "mapping.yaml", reviewer: { valid_to: "2027-01-31" },
      expect: { status: "blocked", preview_status: "ready", codes: ["INGEST_UFN @mapping:valid_to"], reconciliation: RECON, lines: "canonical" },
    },
    {
      name: "the MYC note raised to USD 1.45/kg since the mapping was confirmed (the review's probe): blocked at its cell",
      file: "sheet-changed.xlsx", mapping: "mapping.yaml", reviewer: { valid_to: "2027-01-31" },
      expect: {
        status: "blocked", preview_status: "blocked",
        codes: ["INGEST_UFN @mapping:valid_to", "INGEST_CONSTANT_SOURCE_CHANGED @GCR!A10"], reconciliation: RECON, lines: "canonical",
      },
    },
  ],
};
