import { G03_CATALOG, G03_EXPECTED, G03_HANSE, G03_MAPPING, G03_SHEETS } from "./g03.js";
import { table, type GoldenSheet } from "./kit.js";

/** G03 as a golden case: the in-test sheet, mapping and canonical lines of `g03.ts`, unchanged (one source). */
export const G03: GoldenSheet = {
  id: "G03",
  title: "Forwarder's wide FCL buy sheet, carriers per row",
  source_name: "elbkai-fcl-q1.xlsx",
  quirks: "\"Währung: USD\" in B2, header on row 5, hidden column K \"Int. Kosten\", ports with markers (\"Ningbo*\"), dates mixing Excel serials and \"31.01.2027\", BAF \"incl.\" on the Hanse rows, 40DC blank on two lanes, a merged note row 14 stating a GRI amount",
  tenant: "elbkai",
  as_of: "2026-11-27",
  catalog: G03_CATALOG,
  files: [{ name: "sheet.xlsx", kind: "xlsx", sheets: G03_SHEETS }],
  mappings: { "mapping.yaml": G03_MAPPING.trimStart() },
  lines: G03_EXPECTED.map((l) => ({ ...l, included: l.carrier === G03_HANSE ? ["BAF"] : [] })),
  runs: [{
    name: "as sent",
    file: "sheet.xlsx", mapping: "mapping.yaml",
    expect: {
      status: "needs_acknowledgement",
      codes: ["INGEST_HIDDEN_COLUMN_IGNORED @FCL Q1!K5", "INGEST_NOTE_WITH_AMOUNT @FCL Q1!A14"],
      reconciliation: [table("FCL Q1", 1, { data_rows: 10, mapped: 9, skipped: { note: 1 }, lines: 25 })],
      lines: "canonical",
    },
  }],
};
