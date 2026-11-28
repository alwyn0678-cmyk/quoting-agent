import { pick, rng, table, written, type GoldenLine, type GoldenSheet } from "./kit.js";

/**
 * G06 `lumenstrait-air-buy.csv` (research golden set; multi-airline CSV; M5 M6 M8 M11). 10 rows from
 * Kestrelline, Veldtwind and Polderwing. Columns Airline · Orig · Dest · Via · Valid From · Valid To · Currency ·
 * Min · -45 · 45-99 kg · 100-299 kg · 300-499 kg · 500-999 kg · 1000+ · FSC/kg · SSC/kg; dates "01/12/2026";
 * FSC "incl" for one airline (Polderwing), "at cost" on one row (8); rows 7 and 9 duplicate with different
 * rates. 8 lines after the reviewer drops row 9 and excludes the "at cost" row; break minimums come from the
 * range headers. Raises INGEST_DUPLICATE_IN_FILE and INGEST_SUBJECT_TO_UNRESOLVED as sent; under a mapping
 * without date: [DMY], INGEST_DATE_ORDER_UNDECLARED. Rates INVENTED (seeded).
 */

const ROWS = [
  ["Kestrelline Air Cargo", "FRA", null, "USD"], ["Kestrelline Air Cargo", "LHR", null, "USD"], ["Kestrelline Air Cargo", "AMS", null, "USD"],
  ["Veldtwind Air Cargo", "JNB", "DXB", "EUR"], ["Veldtwind Air Cargo", "CDG", null, "EUR"],
  ["Polderwing Cargo", "AMS", null, "EUR"], ["Polderwing Cargo", "MUC", "AMS", "EUR"], ["Polderwing Cargo", "AMS", null, "EUR"],
  ["Kestrelline Air Cargo", "ORD", "FRA", "USD"], ["Veldtwind Air Cargo", "NRT", null, "EUR"],
] as const;
/** Grid rows (the header is row 1): 7 and 9 repeat one lane; 8 has SSC "at cost". */
const DUP_FIRST = 7;
const DUP_SECOND = 9;
const AT_COST = 8;

const r = rng(6);
/** Cents: Min, -45, the five breaks (falling), FSC and SSC per kg. */
const RATES = ROWS.map(() => {
  let rate = pick(r, 420, 560, 5);
  const scale = [rate];
  for (let i = 0; i < 5; i++) scale.push((rate -= pick(r, 20, 55, 5)));
  return { min: pick(r, 65, 90, 5) * 100, normal: scale[0]!, breaks: scale.slice(1), fsc: pick(r, 80, 110, 5), ssc: pick(r, 10, 16) };
});

const header = "Airline;Orig;Dest;Via;Valid From;Valid To;Currency;Min;-45;45-99 kg;100-299 kg;300-499 kg;500-999 kg;1000+;FSC/kg;SSC/kg";
const text = [header, ...ROWS.map(([airline, dest, via, currency], i) => {
  const x = RATES[i]!;
  const row = i + 2;
  const fsc = airline === "Polderwing Cargo" ? "incl" : written(x.fsc, "comma");
  const ssc = row === AT_COST ? "at cost" : written(x.ssc, "comma");
  return [airline, "SIN", dest, via ?? "", "01/12/2026", "28/02/2027", currency, written(x.min, "comma"), written(x.normal, "comma"), ...x.breaks.map((b) => written(b, "comma")), fsc, ssc].join(";");
})].join("\r\n") + "\r\n";

const MAPPING = `# Lumenstrait's multi-airline air buy rates, a CSV export (golden sheet G06).
mapping: lumenstrait/air-buy-csv
version: 1
match: { file: [csv], header_contains: [Airline, Orig, Dest, "-45", "1000+"] }
csv: { delimiter: ";", encoding: utf-8 }
tariff:
  id: lumenstrait-air-buy
  mode: AIR
  price_kind: BUY
  carrier: { column: carrier }
  validity: { from: { column: valid_from }, to: { column: valid_to } }
tables:
  - sheet: csv
    header_rows: [1]
    data: { start_row: 2 }
    ignore_columns: [{ header: Via, reason: routing (informational) }]
    columns:
      carrier: { header: Airline }
      origin: { header: Orig, parse: place }
      destination: { header: Dest, parse: place }
      valid_from: { header: Valid From, parse: { date: [DMY] } }
      valid_to: { header: Valid To, parse: { date: [DMY] } }
      currency: { header: Currency }
    breaks:
      normal: { header: "-45" }
      min: { header: Min }
      columns: ["45-99 kg", "100-299 kg", "300-499 kg", "500-999 kg", "1000+"]
      charge: { code: AF, category: FREIGHT, basis: PER_KG_CHARGEABLE, description: Air freight }
    charges:
      - { header: FSC/kg, code: FSC, category: SURCHARGE, basis: PER_KG_CHARGEABLE, description: Fuel surcharge }
      - { header: SSC/kg, code: SSC, category: SURCHARGE, basis: PER_KG_CHARGEABLE, description: Security surcharge }
numbers: { decimal: ",", thousands: "" }
tokens: { incl: INCLUDED, at cost: SUBJECT_TO }
`;

const MINS = ["45", "100", "300", "500", "1000"];
const lines: GoldenLine[] = ROWS.flatMap(([airline, dest, , currency], i): GoldenLine[] => {
  const row = i + 2;
  if (row === AT_COST || row === DUP_SECOND) return [];
  const x = RATES[i]!;
  const polder = airline === "Polderwing Cargo";
  return [{
    mode: "AIR", carrier: airline, origin: { iata: "SIN" }, destination: { iata: dest }, price_kind: "BUY", valid_from: "2026-12-01", valid_to: "2027-02-28",
    included: polder ? ["FSC"] : [],
    charges: [
      { code: "AF", basis: "PER_KG_CHARGEABLE", currency, rate: String(x.normal / 100), min: String(x.min / 100), breaks: x.breaks.map((b, k) => ({ min_kg: MINS[k]!, rate: String(b / 100) })) },
      ...(polder ? [] : [{ code: "FSC", basis: "PER_KG_CHARGEABLE", currency, rate: String(x.fsc / 100) }]),
      { code: "SSC", basis: "PER_KG_CHARGEABLE", currency, rate: String(x.ssc / 100) },
    ],
  }];
});

export const G06: GoldenSheet = {
  id: "G06",
  title: "Multi-airline air buy CSV: range-header breaks, a duplicate, an at-cost surcharge",
  source_name: "lumenstrait-air-buy.csv",
  quirks: "a semicolon CSV with decimal commas, \"01/12/2026\" dates (day first only by declaration), breaks named by ranges (\"45-99 kg\" … \"1000+\"), FSC \"incl\" for one airline, SSC \"at cost\" on one row, rows 7 and 9 the same lane with different rates",
  tenant: "lumenstrait",
  as_of: "2026-11-27",
  catalog: { charge_codes: ["AF", "FSC", "SSC"] },
  files: [{ name: "sheet.csv", kind: "csv", text, encoding: "utf-8" }],
  mappings: { "mapping.yaml": MAPPING, "mapping-no-date-order.yaml": MAPPING.replaceAll("{ date: [DMY] }", "{ date: [excel_serial] }").replace("version: 1", "version: 2") },
  lines,
  runs: [
    {
      name: "as sent: the duplicate and the at-cost surcharge block",
      file: "sheet.csv", mapping: "mapping.yaml",
      expect: {
        status: "blocked", codes: [`INGEST_DUPLICATE_IN_FILE @csv!I${DUP_SECOND}`, `INGEST_SUBJECT_TO_UNRESOLVED @csv!P${AT_COST}`],
        reconciliation: [table("csv", 1, { data_rows: 10, mapped: 9, rejected: { INGEST_SUBJECT_TO_UNRESOLVED: 1 }, lines: 9 })],
        lines: "unscored",
      },
    },
    {
      name: `the reviewer drops row ${DUP_SECOND} (the duplicate of row ${DUP_FIRST}) and excludes the at-cost row ${AT_COST}`,
      file: "sheet.csv", mapping: "mapping.yaml", reviewer: { exclude_rows: [{ sheet: "csv", row: DUP_SECOND }, { sheet: "csv", row: AT_COST }] },
      expect: {
        status: "ready", codes: [],
        reconciliation: [table("csv", 1, { data_rows: 10, mapped: 8, skipped: { excluded_by_reviewer: 2 }, lines: 8 })],
        lines: "canonical",
      },
    },
    {
      name: "a mapping without date: [DMY]: no date is guessed",
      file: "sheet.csv", mapping: "mapping-no-date-order.yaml",
      expect: {
        status: "blocked",
        codes: [...ROWS.map((_, i) => `INGEST_DATE_ORDER_UNDECLARED @csv!E${i + 2}`), "INGEST_NO_LINES"],
        reconciliation: [table("csv", 1, { data_rows: 10, mapped: 0, rejected: { INGEST_DATE_ORDER_UNDECLARED: 10 }, lines: 0 })],
        lines: "none",
      },
    },
  ],
};
