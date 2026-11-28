import { G07_CATALOG, G07_EXPECTED, G07_MAPPING, G07_SHEETS, g07Line } from "./g07.js";
import { table, type GoldenSheet } from "./kit.js";

/** G07 as a golden case: the in-test sheet, mapping and canonical lines of `g07.ts`, unchanged (one source). */
export const G07: GoldenSheet = {
  id: "G07",
  title: "German groupage zone × weight matrix with a zones sheet",
  source_name: "elbkai-groupage-de.xlsx",
  quirks: "WGR shape: \"bis kg\" upper bounds × Zone 1–4 with decimal commas, a Zonen sheet of PLZ-2 lists and ranges (\"20-25; 27; 29\"), a Bedingungen sheet with the chargeable-weight rule, the diesel floater and a pallet rule",
  tenant: "elbkai",
  as_of: "2026-11-27",
  catalog: G07_CATALOG,
  files: [{ name: "sheet.xlsx", kind: "xlsx", sheets: G07_SHEETS }],
  mappings: { "mapping.yaml": G07_MAPPING.trimStart() },
  lines: G07_EXPECTED,
  runs: [
    {
      name: "with the tenant's diesel rule",
      file: "sheet.xlsx", mapping: "mapping.yaml",
      expect: {
        status: "needs_acknowledgement", codes: ["INGEST_NOTE_IGNORED @Bedingungen!A3"],
        reconciliation: [table("Tarif", 1, { data_rows: 14, mapped: 14, lines: 4 })],
        lines: "canonical",
      },
    },
    {
      name: "a tenant without the diesel rule: the floater is subject to, unresolved",
      file: "sheet.xlsx", mapping: "mapping.yaml", catalog: { charge_codes: ["FRT", "FSC"] },
      expect: {
        status: "blocked", codes: ["INGEST_NOTE_IGNORED @Bedingungen!A3", "INGEST_SUBJECT_TO_UNRESOLVED @Bedingungen!A2"],
        reconciliation: [table("Tarif", 1, { data_rows: 14, mapped: 14, lines: 4 })],
        lines: ["EK-DE-1", "EK-DE-2", "EK-DE-3", "EK-DE-4"].map((z) => g07Line(z, false)),
      },
    },
  ],
};
