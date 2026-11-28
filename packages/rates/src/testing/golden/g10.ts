import type { CellSpec } from "../workbook.js";
import { pick, rng, table, type GoldenLine, type GoldenSheet } from "./kit.js";

/**
 * G10 `kopjeveld-durban.xlsx` (research golden set; a multi-tariff workbook; M3 M4 M13 M19). Tabs "FCL ZADUR"
 * (Cape Meridian Shipping; headers "Ocean USD", "THC ZAR"), "LCL ZADUR", "Read me", and a hidden "Old rates (do
 * not use)" sheet with 2025 dates. Two tariffs from one upload: 6 FCL lines + 4 LCL lines, none ending before
 * 2026-12-01. Raises INGEST_HIDDEN_SHEET_IGNORED; "Read me" yields no rows, which is not an error.
 * Rates INVENTED (seeded).
 */

const FCL = [["Rotterdam", "NLRTM"], ["Shanghai", "CNSHA"]] as const;
const EQUIPMENT = [["20DC", "22G1"], ["40DC", "42G1"], ["40HC", "45G1"]] as const;
const LCL = [["Rotterdam", "NLRTM"], ["Hamburg", "DEHAM"], ["Singapore", "SGSIN"], ["Shanghai", "CNSHA"]] as const;

const r = rng(10);
const OCEAN = FCL.map(() => {
  const twenty = pick(r, 1100, 1600, 25);
  const forty = twenty + pick(r, 600, 900, 25);
  return [twenty, forty, forty + pick(r, 50, 150, 25)];
});
const THC = [4850, 6950, 6950]; // ZAR per container, by equipment
const LCL_RATES = LCL.map(() => ({ rate: pick(r, 55, 85), min: pick(r, 55, 85, 5) }));

const fclRows: CellSpec[][] = [
  ["Cape Meridian Shipping — Durban export, FCL"],
  [],
  ["POL", "POD", "Equipment", "Ocean USD", "THC ZAR", "Valid from", "Valid to"],
  ...FCL.flatMap(([pod], l) => EQUIPMENT.map(([eq], e): CellSpec[] => ["Durban", pod, eq, OCEAN[l]![e]!, THC[e]!, { date: "2026-12-01" }, { date: "2027-03-31" }])),
];
const lclRows: CellSpec[][] = [
  ["Cape Meridian Shipping — Durban export, LCL"],
  [],
  ["POL", "POD", "Rate W/M", "Min", "Currency", "Valid from", "Valid to"],
  ...LCL.map(([pod], i): CellSpec[] => ["Durban", pod, LCL_RATES[i]!.rate, `USD ${LCL_RATES[i]!.min}`, "USD", "01.12.2026", "31.03.2027"]),
];
const oldRows: CellSpec[][] = [
  ["POL", "POD", "Equipment", "Ocean USD", "Valid from", "Valid to"],
  ["Durban", "Rotterdam", "20DC", 1980, "01.01.2025", "31.03.2025"],
  ["Durban", "Shanghai", "40HC", 2450, "01.01.2025", "31.03.2025"],
];

const MAPPING = `# Kopjeveld's Durban export workbook: an FCL and an LCL tariff in one upload (golden sheet G10).
mapping: kopjeveld/durban-export
version: 1
match: { file: [xlsx], sheet: "ZADUR$", header_contains: [POL, POD, Valid from] }
tariff:
  mode: FCL
  price_kind: BUY
  carrier: { const: Cape Meridian Shipping }
  validity: { from: { column: valid_from }, to: { column: valid_to } }
tables:
  - sheet: FCL ZADUR
    tariff: { id: kopjeveld-fcl-zadur, mode: FCL, currency: { cell: D3, pattern: "Ocean ([A-Z]{3})" } }
    header_rows: [3]
    data: { start_row: 4, stop: { blank_rows: 1 } }
    columns:
      origin: { header: POL, parse: place }
      destination: { header: POD, parse: place }
      equipment: { header: Equipment, parse: equipment }
      valid_from: { header: Valid from, parse: { date: [DMY] } }
      valid_to: { header: Valid to, parse: { date: [DMY] } }
    freight: { header: Ocean USD, charge: { code: OF, category: FREIGHT, basis: PER_CONTAINER, description: Ocean freight } }
    charges:
      - { header: THC ZAR, code: THC, category: LOCAL, basis: PER_CONTAINER, currency: ZAR, description: Origin terminal handling }
  - sheet: LCL ZADUR
    tariff: { id: kopjeveld-lcl-zadur, mode: LCL }
    header_rows: [3]
    data: { start_row: 4, stop: { blank_rows: 1 } }
    columns:
      origin: { header: POL, parse: place }
      destination: { header: POD, parse: place }
      currency: { header: Currency }
      valid_from: { header: Valid from, parse: { date: [DMY] } }
      valid_to: { header: Valid to, parse: { date: [DMY] } }
    freight: { header: Rate W/M, min: { header: Min }, charge: { code: OF, category: FREIGHT, basis: PER_WM, description: LCL ocean freight } }
numbers: { decimal: ".", thousands: "," }
ignore_sheets:
  - { sheet: Read me, reason: instructions }
  - { sheet: Old rates (do not use), reason: superseded 2025 rates }
ignore_cells:
  - { sheet: FCL ZADUR, range: A1, reason: title }
  - { sheet: LCL ZADUR, range: A1, reason: title }
`;

const lines: GoldenLine[] = [
  ...FCL.flatMap(([, pod], l) => EQUIPMENT.map(([, iso], e): GoldenLine => ({
    mode: "FCL", carrier: "Cape Meridian Shipping", origin: { unlocode: "ZADUR" }, destination: { unlocode: pod }, equipment: iso, price_kind: "BUY",
    valid_from: "2026-12-01", valid_to: "2027-03-31",
    charges: [{ code: "OF", basis: "PER_CONTAINER", currency: "USD", rate: String(OCEAN[l]![e]!) }, { code: "THC", basis: "PER_CONTAINER", currency: "ZAR", rate: String(THC[e]!) }],
  }))),
  ...LCL.map(([, pod], i): GoldenLine => ({
    mode: "LCL", carrier: "Cape Meridian Shipping", origin: { unlocode: "ZADUR" }, destination: { unlocode: pod }, price_kind: "BUY",
    valid_from: "2026-12-01", valid_to: "2027-03-31",
    charges: [{ code: "OF", basis: "PER_WM", currency: "USD", rate: String(LCL_RATES[i]!.rate), min: String(LCL_RATES[i]!.min) }],
  })),
];

export const G10: GoldenSheet = {
  id: "G10",
  title: "One workbook, two tariffs (FCL and LCL), a read-me and a hidden sheet of old rates",
  source_name: "kopjeveld-durban.xlsx",
  quirks: "several tabs and tariffs per workbook, currencies in the headers (\"Ocean USD\", \"THC ZAR\") and in a column, Excel date cells beside text dates, a \"Read me\" tab, a hidden sheet of 2025 rates",
  tenant: "kopjeveld",
  as_of: "2026-11-27",
  catalog: { charge_codes: ["OF", "THC"] },
  files: [{
    name: "sheet.xlsx", kind: "xlsx", sheets: [
      { name: "FCL ZADUR", rows: fclRows },
      { name: "LCL ZADUR", rows: lclRows },
      { name: "Read me", rows: [["How to read this workbook: FCL and LCL export rates ex Durban, per container and per W/M."], ["Rates are subject to space and equipment availability."]] },
      { name: "Old rates (do not use)", hidden: true, rows: oldRows },
    ],
  }],
  mappings: { "mapping.yaml": MAPPING },
  lines,
  runs: [{
    name: "as sent",
    file: "sheet.xlsx", mapping: "mapping.yaml",
    expect: {
      status: "needs_acknowledgement", codes: ["INGEST_HIDDEN_SHEET_IGNORED @Old rates (do not use)!A1"],
      reconciliation: [table("FCL ZADUR", 1, { data_rows: 6, mapped: 6, lines: 6 }), table("LCL ZADUR", 2, { data_rows: 4, mapped: 4, lines: 4 })],
      lines: "canonical",
    },
  }],
};
