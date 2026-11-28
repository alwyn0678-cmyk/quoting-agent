import { pick, rng, table, written, type GoldenLine, type GoldenSheet } from "./kit.js";

/**
 * G09 `elbkai-ftl-lanes.csv` (research golden set; a TMS export; M5 M6 M8). Carrier Heidewind Transport.
 * Semicolon CSV, Windows-1252, decimal comma; header "Von PLZ;Nach PLZ;Preis je LKW;Gültig bis;Bemerkung"; no
 * valid-from; 3 of 12 rows say "auf Anfrage". 9 FTL lines PER_TRUCK EUR + 3 rows SKIPPED(on_request), the ends
 * a zone table HW-PLZ2 with one zone per PLZ-2 prefix (generated from the prefixes the export uses). Raises
 * INGEST_NO_VALIDITY until the mapping supplies valid_from (a reviewer cannot: it is a start date).
 * Rates INVENTED (seeded).
 */

const LANES = [["20", "80"], ["20", "60"], ["20", "70"], ["22", "50"], ["22", "40"], ["28", "90"], ["28", "01"], ["20", "10"], ["22", "80"], ["28", "60"], ["20", "04"], ["22", "70"]] as const;
const ON_REQUEST = new Set([5, 9, 12]); // grid rows (the header is row 1)
const REMARKS: Record<number, string> = { 3: "Kühlware möglich", 6: "Hebebühne gegen Aufpreis", 9: "nur Mo–Fr" };

const r = rng(9);
const PRICES = LANES.map(() => pick(r, 48_000, 165_000, 50));

const text = ["Von PLZ;Nach PLZ;Preis je LKW;Gültig bis;Bemerkung", ...LANES.map(([from, to], i) => {
  const row = i + 2;
  return [from, to, ON_REQUEST.has(row) ? "auf Anfrage" : written(PRICES[i]!, "de"), "31.03.2027", REMARKS[row] ?? ""].join(";");
})].join("\r\n") + "\r\n";

const PREFIXES = [...new Set(LANES.flat())].sort();

const mapping = (withStart: boolean) => `# Heidewind Transport's FTL lane prices, a TMS export (golden sheet G09${withStart ? "" : ": the export as read without a start date"}).
mapping: elbkai/heidewind-ftl
version: ${withStart ? 2 : 1}
match: { file: [csv], header_contains: [Von PLZ, Nach PLZ, Preis je LKW] }
csv: { delimiter: ";", encoding: windows-1252 }
tariff:
  id: elbkai-heidewind-ftl
  mode: FTL
  price_kind: BUY
  carrier: { const: Heidewind Transport }
  currency: { const: EUR }
  validity:${withStart ? `
    # The export carries no start date; Elbkai confirmed the prices apply from the 1 December 2026 tender round.
    from: { const: "2026-12-01" }` : ""}
    to: { column: valid_to }
tables:
  - sheet: csv
    header_rows: [1]
    data: { start_row: 2 }
    ignore_columns: [{ header: Bemerkung, reason: free text }]
    columns:
      origin: { header: Von PLZ, parse: place }
      destination: { header: Nach PLZ, parse: place }
      valid_to: { header: Gültig bis, parse: { date: [DMY] } }
    freight: { header: Preis je LKW, charge: { code: TRK, category: FREIGHT, basis: PER_TRUCK, description: Full truck load } }
numbers: { decimal: ",", thousands: "." }
tokens: { auf Anfrage: ON_REQUEST }
places:
  aliases: { ${PREFIXES.map((p) => `"${p}": HW-${p}`).join(", ")} }
zones:
  - table: HW-PLZ2
    const:
${PREFIXES.map((p) => `      - { id: HW-${p}, country: DE, prefix_len: 2, prefixes: ["${p}"] }`).join("\n")}
`;

const lines: GoldenLine[] = LANES.flatMap(([from, to], i): GoldenLine[] => (ON_REQUEST.has(i + 2) ? [] : [{
  mode: "FTL", carrier: "Heidewind Transport", origin: { zone: `HW-${from}` }, destination: { zone: `HW-${to}` }, price_kind: "BUY",
  valid_from: "2026-12-01", valid_to: "2027-03-31",
  charges: [{ code: "TRK", basis: "PER_TRUCK", currency: "EUR", rate: String(PRICES[i]! / 100) }],
}]));

export const G09: GoldenSheet = {
  id: "G09",
  title: "FTL lane prices from a TMS export: Windows-1252 CSV, no start date",
  source_name: "elbkai-ftl-lanes.csv",
  quirks: "a semicolon CSV in Windows-1252 with decimal commas, PLZ-2 prefixes as ends, an end date per row and no start date, three rows \"auf Anfrage\"",
  tenant: "elbkai",
  as_of: "2026-11-27",
  catalog: { charge_codes: ["TRK"] },
  files: [{ name: "sheet.csv", kind: "csv", text, encoding: "windows-1252" }],
  mappings: { "mapping.yaml": mapping(true), "mapping-no-start.yaml": mapping(false) },
  lines,
  runs: [
    {
      name: "the mapping supplies the start date",
      file: "sheet.csv", mapping: "mapping.yaml",
      expect: { status: "ready", codes: [], reconciliation: [table("csv", 1, { data_rows: 12, mapped: 9, skipped: { on_request: 3 }, lines: 9 })], lines: "canonical" },
    },
    {
      name: "read without a start date: no validity, never a reviewer's to supply",
      file: "sheet.csv", mapping: "mapping-no-start.yaml",
      expect: {
        status: "blocked", codes: [...LANES.map((_, i) => `INGEST_NO_VALIDITY @csv!A${i + 2}`), "INGEST_NO_LINES"],
        reconciliation: [table("csv", 1, { data_rows: 12, mapped: 0, rejected: { INGEST_NO_VALIDITY: 12 }, lines: 0 })], lines: "none",
      },
    },
  ],
};
