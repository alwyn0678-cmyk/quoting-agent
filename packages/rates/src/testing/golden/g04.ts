import type { CellSpec } from "../workbook.js";
import { pick, rng, table, type GoldenLine, type GoldenSheet } from "./kit.js";

/**
 * G04 `linkport-lcl-coloader.xlsx` (research golden set; RIEGE LCL + VGL; M5 M6 M11). Carrier Straits Express
 * Line. Columns POL · POD · Via · Rate W/M · Min · Currency · Valid until · Remarks; header note "1 W/M = 1 cbm
 * or 1000 kgs whichever greater"; Min is "USD 65" or "1 cbm"; a remark "HV 15-25 cbm USD 10/W/M; 25-35 cbm USD
 * 15/W/M". 8 lines OF PER_WM with a money minimum ("1 cbm" = rate × 1 only because the mapping declares
 * min_unit: wm). Raises INGEST_NOTE_WITH_AMOUNT. (The research's "if the HV remark is mapped" variant needs an
 * HV-surcharge shape the interpreter does not have; its shared endpoint is covered by the range tests.)
 * Rates INVENTED (seeded).
 */

const LANES = [["Rotterdam", "NLRTM", "Singapore", "SGSIN", null], ["Rotterdam", "NLRTM", "Shanghai", "CNSHA", "Singapore"], ["Rotterdam", "NLRTM", "Hong Kong", "HKHKG", "Singapore"],
  ["Rotterdam", "NLRTM", "Port Klang", "MYPKG", "Singapore"], ["Hamburg", "DEHAM", "Singapore", "SGSIN", null], ["Hamburg", "DEHAM", "Ningbo", "CNNGB", "Singapore"],
  ["Antwerp", "BEANR", "Singapore", "SGSIN", null], ["Antwerp", "BEANR", "Laem Chabang", "THLCH", "Singapore"]] as const;
const r = rng(4);
/** Rate per W/M, and the minimum: a money amount, or "1 cbm" on every other lane. */
const OFFERS = LANES.map((_, i) => {
  const rate = i === 0 ? 48 : pick(r, 45, 62);
  return { rate, min: i === 0 ? 65 : i % 2 === 1 ? null : pick(r, 60, 80, 5) };
});

const rows: CellSpec[][] = [
  ["Straits Express Line — LCL co-loading tariff ex Europe, valid from 01.12.2026"],
  ["1 W/M = 1 cbm or 1000 kgs whichever greater"],
  [],
  ["POL", "POD", "Via", "Rate W/M", "Min", "Currency", "Valid until", "Remarks"],
  ...LANES.map(([pol, , pod, , via], i): CellSpec[] => [pol, pod, via, OFFERS[i]!.rate, OFFERS[i]!.min === null ? "1 cbm" : `USD ${OFFERS[i]!.min}`, "USD", "28.02.2027", i === 2 ? "weekly via SIN" : null]),
  [],
  ["Remarks: HV 15-25 cbm USD 10/W/M; 25-35 cbm USD 15/W/M"],
];

const MAPPING = `# Straits Express Line's LCL co-loading tariff, as Linkport receives it (golden sheet G04).
mapping: linkport/straits-lcl
version: 1
match: { file: [xlsx], sheet: "^LCL$", header_contains: [POL, POD, Rate W/M] }
tariff:
  id: linkport-straits-lcl
  mode: LCL
  price_kind: BUY
  carrier: { const: Straits Express Line }
  validity: { from: { cell: A1, pattern: "valid from (\\\\S+)", date: [DMY] }, to: { column: valid_to } }
tables:
  - sheet: LCL
    header_rows: [4]
    data: { start_row: 5, stop: { blank_rows: 1 } }
    ignore_columns: [{ header: Via, reason: transhipment port (informational) }, { header: Remarks, reason: free text }]
    columns:
      origin: { header: POL, parse: place }
      destination: { header: POD, parse: place }
      currency: { header: Currency }
      valid_to: { header: Valid until, parse: { date: [DMY] } }
    freight:
      header: Rate W/M
      min: { header: Min }
      min_unit: wm
      charge: { code: OF, category: FREIGHT, basis: PER_WM, description: LCL ocean freight }
numbers: { decimal: ".", thousands: "," }
notes: [{ sheet: LCL, range: A14 }]
ignore_cells: [{ sheet: LCL, range: A1:A2, reason: title and the W/M definition (the PER_WM basis) }]
`;

const lines: GoldenLine[] = LANES.map(([, pol, , pod], i) => ({
  mode: "LCL", carrier: "Straits Express Line", origin: { unlocode: pol }, destination: { unlocode: pod }, price_kind: "BUY" as const,
  valid_from: "2026-12-01", valid_to: "2027-02-28",
  charges: [{ code: "OF", basis: "PER_WM", currency: "USD", rate: String(OFFERS[i]!.rate), min: String(OFFERS[i]!.min ?? OFFERS[i]!.rate) }],
}));

export const G04: GoldenSheet = {
  id: "G04",
  title: "Co-loader LCL tariff per W/M with minimums in money or cbm",
  source_name: "linkport-lcl-coloader.xlsx",
  quirks: "RIEGE LCL + VGL: W/M rate with a minimum written \"USD 65\" or \"1 cbm\", a currency column, a W/M definition note, a high-volume remark with shared range endpoints and amounts",
  tenant: "linkport",
  as_of: "2026-11-27",
  catalog: { charge_codes: ["OF"] },
  files: [{ name: "sheet.xlsx", kind: "xlsx", sheets: [{ name: "LCL", rows }] }],
  mappings: { "mapping.yaml": MAPPING },
  lines,
  runs: [{
    name: "as sent",
    file: "sheet.xlsx", mapping: "mapping.yaml",
    expect: {
      status: "needs_acknowledgement", codes: ["INGEST_NOTE_WITH_AMOUNT @LCL!A14"],
      reconciliation: [table("LCL", 1, { data_rows: 8, mapped: 8, lines: 8 })],
      lines: "canonical",
    },
  }],
};
