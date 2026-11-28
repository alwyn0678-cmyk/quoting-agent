import type { ExpectedLine } from "../score.js";
import { excelSerial, type CellSpec, type SheetSpec } from "../workbook.js";
/**
 * Golden sheet G03 (research golden set): `elbkai-fcl-q1.xlsx`, a German forwarder's wide FCL buy sheet
 * — carriers per row, "Währung: USD" in B2, the header on row 5, a hidden column K "Int. Kosten", ports
 * with markers ("Ningbo*"), dates mixing Excel serials and "31.01.2027", BAF "incl." on the Hanse rows,
 * 40DC blank on two lanes, and a merged note row 14 stating a GRI amount. Rates are invented.
 * It must map to 25 lines (9 rows × 3 equipment − 2 blanks) with precision = recall = 100 %, raise
 * INGEST_HIDDEN_COLUMN_IGNORED and INGEST_NOTE_WITH_AMOUNT, and skip row 14 as a note.
 */

const from = excelSerial("2027-01-01");
const to = excelSerial("2027-03-31");
//           Carrier                   POL            POD           Via          Valid from     Valid to       20DC     40DC        40HC     BAF 20   Int.K  BAF 40   ETS/TEU Remarks
const DATA: CellSpec[][] = [
  ["Northwind Lines",         "Hamburg",     "Shanghai",   null,        from,          "31.03.2027", 1850,    2950,       3050,    420,     95,    840,     18,     null],
  ["Northwind Lines",         "Hamburg",     "Ningbo*",    null,        "01.01.2027",  to,           "1.875", "2.990",    "3.090", 420,     95,    840,     18,     "Transit ca. 32 Tage"],
  ["Northwind Lines",         "Bremerhaven", "Singapore",  "Rotterdam", "01.01.2027",  "31.03.2027", 1650,    null,       2790,    390,     90,    780,     18,     null],
  ["Hanse Ocean Carriers",    "Hamburg",     "CNSHA",      null,        from,          to,           1790,    2890,       2990,    "incl.", 80,    "incl.", 18,     "BAF inkludiert"],
  ["Hanse Ocean Carriers",    "Hamburg",     "Port Klang", "Singapore", "01.01.2027",  "31.03.2027", 1720,    2810,       2920,    "incl.", 80,    "incl.", 18,     null],
  ["Hanse Ocean Carriers",    "Bremerhaven", "HCMC",       null,        "01.01.2027",  "31.03.2027", 1900,    null,       3150,    "incl.", 85,    "incl.", 18,     null],
  ["Meridian Container Line", "Hamburg",     "Shanghai",   null,        "01.01.2027",  "31.03.2027", 1810,    "2.920,00", 3010,    410,     92,    820,     18,     null],
  ["Meridian Container Line", "Hamburg",     "Ningbo*",    null,        "01.01.2027",  "31.03.2027", 1830,    2940,       3040,    410,     92,    820,     18,     null],
];
const LAST: CellSpec[] = ["Meridian Container Line", "Bremerhaven", "Jebel Ali", null, "01.01.2027", "31.03.2027", 1450, 2350, 2450, 380, 70, 760, 18, null];

export const G03_SHEETS: SheetSpec[] = [{
  name: "FCL Q1",
  rows: [
    ["Elbkai Logistik – Seefracht FCL Q1/2027 (Einkauf)"],
    [null, "Währung: USD"],
    [],
    [],
    ["Carrier", "POL", "POD", "Via", "Valid from", "Valid to", "20DC", "40DC", "40HC", "BAF 20", "Int. Kosten", "BAF 40", "ETS/TEU", "Remarks"],
    ...DATA,
    ["*** ab 15.01. GRI USD 300/TEU – nicht enthalten ***"],
    LAST,
  ],
  merges: ["A14:N14"],
  hiddenCols: ["K"],
}];

export const G03_MAPPING = `
mapping: elbkai/fcl-wide
# v2 (P2a review): declares three_digit_group — the text "1.875" is 1875 here, never 1.875.
version: 2
match: { file: [xlsx], sheet: "^FCL", header_contains: [POL, POD, 40HC] }
tariff:
  id: elbkai-fcl-q1
  mode: FCL
  price_kind: BUY
  carrier: { column: carrier }
  currency: { cell: B2, pattern: "Währung:\\\\s*([A-Z]{3})" }
  validity: { from: { column: valid_from }, to: { column: valid_to } }
tables:
  - sheet: FCL Q1
    header_rows: [5]
    data: { start_row: 6, stop: { blank_rows: 2 } }
    skip_rows: [{ col: A, regex: "^\\\\*{3}", reason: note }]
    ignore_columns:
      - { header: "Int. Kosten", reason: internal costs }
      - { header: Via, reason: transhipment port (informational) }
      - { header: Remarks, reason: free text }
    columns:
      carrier: { header: Carrier }
      origin: { header: POL, parse: place }
      destination: { header: POD, parse: place }
      valid_from: { header: Valid from, parse: { date: [DMY, excel_serial] } }
      valid_to: { header: Valid to, parse: { date: [DMY, excel_serial] } }
    unpivot:
      columns: { 20DC: 22G1, 40DC: 42G1, 40HC: 45G1 }
      charge: { code: OF, category: FREIGHT, basis: PER_CONTAINER, description: Ocean freight }
    charges:
      - { header: BAF 20, code: BAF, category: SURCHARGE, basis: PER_CONTAINER, equipment: [22G1], description: Bunker adjustment factor }
      - { header: BAF 40, code: BAF, category: SURCHARGE, basis: PER_CONTAINER, equipment: [42G1, 45G1], description: Bunker adjustment factor }
      - { header: ETS/TEU, code: ETS, category: SURCHARGE, basis: PER_TEU, currency: EUR, description: EU ETS surcharge }
numbers: { decimal: ",", thousands: ".", three_digit_group: thousands }
tokens: { "incl.": INCLUDED, "inkl.": INCLUDED }
places: { aliases: { HCMC: VNSGN }, strip_markers: "[*†]" }
ignore_cells: [{ sheet: FCL Q1, range: A1, reason: title }]
`;

export const G03_CATALOG = { charge_codes: ["OF", "BAF", "ETS"] };

/** The canonical lines, written out by hand from the sheet above. */
const line = (carrier: string, pol: string, pod: string, equipment: string, of: string, baf: string | null): ExpectedLine => ({
  mode: "FCL", carrier, origin: { unlocode: pol }, destination: { unlocode: pod }, equipment, price_kind: "BUY",
  valid_from: "2027-01-01", valid_to: "2027-03-31",
  charges: [
    { code: "OF", basis: "PER_CONTAINER", rate: of, currency: "USD" },
    ...(baf ? [{ code: "BAF", basis: "PER_CONTAINER", rate: baf, currency: "USD" }] : []),
    { code: "ETS", basis: "PER_TEU", rate: "18", currency: "EUR" },
  ],
});
const NW = "Northwind Lines";
const HO = "Hanse Ocean Carriers";
/** The carrier whose rows say BAF "incl.". */
export const G03_HANSE = HO;
const MC = "Meridian Container Line";
export const G03_EXPECTED: ExpectedLine[] = [
  line(NW, "DEHAM", "CNSHA", "22G1", "1850", "420"), line(NW, "DEHAM", "CNSHA", "42G1", "2950", "840"), line(NW, "DEHAM", "CNSHA", "45G1", "3050", "840"),
  line(NW, "DEHAM", "CNNGB", "22G1", "1875", "420"), line(NW, "DEHAM", "CNNGB", "42G1", "2990", "840"), line(NW, "DEHAM", "CNNGB", "45G1", "3090", "840"),
  line(NW, "DEBRV", "SGSIN", "22G1", "1650", "390"), line(NW, "DEBRV", "SGSIN", "45G1", "2790", "780"),
  line(HO, "DEHAM", "CNSHA", "22G1", "1790", null), line(HO, "DEHAM", "CNSHA", "42G1", "2890", null), line(HO, "DEHAM", "CNSHA", "45G1", "2990", null),
  line(HO, "DEHAM", "MYPKG", "22G1", "1720", null), line(HO, "DEHAM", "MYPKG", "42G1", "2810", null), line(HO, "DEHAM", "MYPKG", "45G1", "2920", null),
  line(HO, "DEBRV", "VNSGN", "22G1", "1900", null), line(HO, "DEBRV", "VNSGN", "45G1", "3150", null),
  line(MC, "DEHAM", "CNSHA", "22G1", "1810", "410"), line(MC, "DEHAM", "CNSHA", "42G1", "2920.00", "820"), line(MC, "DEHAM", "CNSHA", "45G1", "3010", "820"),
  line(MC, "DEHAM", "CNNGB", "22G1", "1830", "410"), line(MC, "DEHAM", "CNNGB", "42G1", "2940", "820"), line(MC, "DEHAM", "CNNGB", "45G1", "3040", "820"),
  line(MC, "DEBRV", "AEJEA", "22G1", "1450", "380"), line(MC, "DEBRV", "AEJEA", "42G1", "2350", "760"), line(MC, "DEBRV", "AEJEA", "45G1", "2450", "760"),
];
