import type { CellSpec } from "../workbook.js";
import { pick, rng, table, written, type GoldenLine, type GoldenSheet } from "./kit.js";

/**
 * G11 `ventoleste-fak-allin-pt.xlsx` (research golden set; Portuguese all-in; M5 M6 M8 M16). Carrier Atlântico
 * Sul Lines. Columns Origem · Destino · Validade · Frete 20' · Frete 40'HC · Taxas inclusas ("BAF, THC origem") ·
 * Observações; numbers like "1.850,00"; one "sob consulta" cell; "Emitido em 25/11/2026" gives the start.
 * 11 lines OF PER_CONTAINER USD, each with [BAF, THC_O] included, and 1 row SKIPPED(on_request); raises nothing.
 * The research's "6 rows" cannot give both 11 lines and a skipped row (5 priced rows give at most 10), so this
 * sheet has 6 priced rows (one 40'HC not offered) and the 7th row "sob consulta" (ASSUMPTIONS.md O8).
 * Rates INVENTED (seeded).
 */

const ROWS = [["Santos", "BRSSZ", "Rotterdam", "NLRTM"], ["Santos", "BRSSZ", "Antwerp", "BEANR"], ["Santos", "BRSSZ", "Hamburg", "DEHAM"],
  ["Paranaguá", "BRPNG", "Rotterdam", "NLRTM"], ["Rio Grande", "BRRIG", "Rotterdam", "NLRTM"], ["Paranaguá", "BRPNG", "Hamburg", "DEHAM"],
  ["Santos", "BRSSZ", "Valencia", "ESVLC"]] as const;
/** Row index (0-based) whose 40'HC is not offered, and the one on request. */
const NO_40HC = 4;
const ON_REQUEST = 6;

const r = rng(11);
const RATES = ROWS.map((_, i) => {
  if (i === 0) return [115_000, 185_000]; // the research's example: BRSSZ → NLRTM 40'HC 1.850,00
  const twenty = pick(r, 1000, 1400, 25) * 100;
  return [twenty, twenty + pick(r, 600, 800, 25) * 100];
});

const rows: CellSpec[][] = [
  ["Atlântico Sul Lines — Tarifa FAK all-in, exportação Brasil → Europa, valores em USD"],
  ["Emitido em 25/11/2026"],
  [],
  ["Origem", "Destino", "Validade", "Frete 20'", "Frete 40'HC", "Taxas inclusas", "Observações"],
  ...ROWS.map(([pol, , pod], i): CellSpec[] => [
    pol, pod, "31/01/2027",
    i === ON_REQUEST ? "sob consulta" : written(RATES[i]![0]!, "de"),
    i === ON_REQUEST || i === NO_40HC ? null : written(RATES[i]![1]!, "de"),
    "BAF, THC origem", i === 2 ? "Transbordo em Algeciras" : null,
  ]),
];

const MAPPING = `# Atlântico Sul Lines' all-in FAK tariff in Portuguese, as Ventoleste receives it (golden sheet G11).
mapping: ventoleste/atlantico-sul-allin
version: 1
match: { file: [xlsx], sheet: "^Tarifas$", header_contains: [Origem, Destino, Validade] }
tariff:
  id: ventoleste-atlantico-sul
  mode: FCL
  price_kind: BUY
  carrier: { const: Atlântico Sul Lines }
  currency: { cell: A1, pattern: "valores em ([A-Z]{3})" }
  validity:
    from: { cell: A2, pattern: "Emitido em (\\\\S+)", date: [DMY] }
    to: { column: valid_to }
tables:
  - sheet: Tarifas
    header_rows: [4]
    data: { start_row: 5, stop: { blank_rows: 1 } }
    ignore_columns: [{ header: Observações, reason: free text }]
    columns:
      origin: { header: Origem, parse: place }
      destination: { header: Destino, parse: place }
      valid_to: { header: Validade, parse: { date: [DMY] } }
    included: { header: Taxas inclusas, codes: { BAF: BAF, THC origem: THC_O } }
    unpivot:
      columns: { "Frete 20'": 22G1, "Frete 40'HC": 45G1 }
      charge: { code: OF, category: FREIGHT, basis: PER_CONTAINER, description: Frete marítimo (all-in) }
numbers: { decimal: ",", thousands: "." }
tokens: { sob consulta: ON_REQUEST }
`;

const lines: GoldenLine[] = ROWS.flatMap(([, pol, , pod], i) => (i === ON_REQUEST ? [] : (["22G1", "45G1"] as const).flatMap((equipment, e): GoldenLine[] =>
  e === 1 && i === NO_40HC ? [] : [{
    mode: "FCL", carrier: "Atlântico Sul Lines", origin: { unlocode: pol }, destination: { unlocode: pod }, equipment, price_kind: "BUY",
    valid_from: "2026-11-25", valid_to: "2027-01-31", included: ["BAF", "THC_O"],
    charges: [{ code: "OF", basis: "PER_CONTAINER", currency: "USD", rate: String(RATES[i]![e]! / 100) }],
  }])));

export const G11: GoldenSheet = {
  id: "G11",
  title: "Portuguese all-in FAK sheet, included charges by name",
  source_name: "ventoleste-fak-allin-pt.xlsx",
  quirks: "Portuguese headers, \"1.850,00\" numbers (the confusable twin of G01's \"2,950\"), dd/mm/yyyy dates, the start only as \"Emitido em 25/11/2026\", an included-charges column (\"BAF, THC origem\"), one \"sob consulta\" row",
  tenant: "ventoleste",
  as_of: "2026-11-27",
  catalog: { charge_codes: ["OF"] },
  files: [{ name: "sheet.xlsx", kind: "xlsx", sheets: [{ name: "Tarifas", rows }] }],
  mappings: { "mapping.yaml": MAPPING },
  lines,
  runs: [{
    name: "as sent",
    file: "sheet.xlsx", mapping: "mapping.yaml",
    expect: {
      status: "ready", codes: [],
      reconciliation: [table("Tarifas", 1, { data_rows: 7, mapped: 6, skipped: { on_request: 1 }, lines: 11 })],
      lines: "canonical",
    },
  }],
};
