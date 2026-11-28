import type { CellSpec } from "../workbook.js";
import { pick, rng, table, written, type GoldenLine, type GoldenSheet } from "./kit.js";

/**
 * G01 `linkport-fak-asia-neur.xlsx` (research golden set; ONE-FAK shape; M1 M2 M4 M5 M6 M9 M12 M14). Carrier
 * Aurora Shipping. Title "valid from 1st December 2026 / valid till Until Further Notice". Two sub-tables
 * ("Asia to North Europe", "Asia to West Med"), each with a merged two-row header 20'/40'/40' HC/40' HC over
 * Dry/Dry/Dry/Reefer; POL "China Main Ports (1)", "South East Asia (2)"; POD "(3) North Europe Main Ports",
 * "(4) West Med Main Ports"; a city-name Definitions block; cells "USD 2,950"; remarks "subject to OBS, EES,
 * THC and PSS"; an Outport Additionals table. With the reviewer's valid_to 2027-02-28: 16 lines (2 POL groups
 * × 2 tables × 4 equipment). Raises INGEST_UFN, INGEST_SUBJECT_TO_UNRESOLVED ×3 (OBS, EES, PSS; THC links to
 * the local-charges tariff) and INGEST_TABLE_IGNORED. Rates INVENTED (seeded).
 */

const SHEET = "FAK Asia-Europe";
const EQUIPMENT = ["22G1", "42G1", "45G1", "45R1"] as const;
const POL = [["China Main Ports (1)", "CN_MAIN"], ["South East Asia (2)", "SEA_MAIN"]] as const;
const POD = [["(3) North Europe Main Ports", "NEUR_MAIN"], ["(4) West Med Main Ports", "WMED_MAIN"]] as const;

const r = rng(1);
/** Cents per POL × POD × equipment; China → North Europe 40' HC is the research's own example, USD 2,950. */
const RATES = POD.map((_, d) => POL.map((_, p) => {
  if (d === 0 && p === 0) return [165_000, 285_000, 295_000, 430_000];
  const twenty = pick(r, 1400, 1900, 50) * 100;
  const forty = twenty + pick(r, 1000, 1300, 50) * 100;
  return [twenty, forty, forty + pick(r, 50, 150, 50) * 100, forty + pick(r, 1300, 1700, 50) * 100];
}));

const head = (): CellSpec[][] => [
  ["Port of Loading", "Term", "Port of Destination", "Term", "20'", "40'", "40' HC", null],
  [null, null, null, null, "Dry", "Dry", "Dry", "Reefer"],
];
const merges = (top: number): string[] => [`A${top}:A${top + 1}`, `B${top}:B${top + 1}`, `C${top}:C${top + 1}`, `D${top}:D${top + 1}`, `G${top}:H${top}`];
const dataRows = (d: number): CellSpec[][] => POL.map(([pol], p) => [pol, "CY", POD[d]![0], "CY", ...RATES[d]![p]!.map((c) => `USD ${written(c, "en")}`)]);

const rows: CellSpec[][] = [
  ["Aurora Shipping — Ocean Transport Tariff & Charges, FAK, Asia to Europe"],
  ["valid from 1st December 2026 / valid till Until Further Notice"],
  [],
  ["Asia to North Europe"],
  ...head(), ...dataRows(0),
  [],
  ["Asia to West Med"],
  ...head(), ...dataRows(1),
  [],
  ["Remarks"],
  ["The Basic Ocean Rate is subject to the following: OBS, EES, THC and PSS."],
  [],
  ["Definitions"],
  ["(1) China Main Ports: Shanghai, Ningbo, Shenzhen"],
  ["(2) South East Asia: Singapore, Port Klang, Laem Chabang"],
  ["(3) North Europe Main Ports: Rotterdam, Antwerp, Hamburg"],
  ["(4) West Med Main Ports: Genoa, Valencia"],
  [],
  ["Outport Additionals"],
  ["Port", "Term", "20'", "40'"],
  ["Qingdao", "CY", "USD 150", "USD 300"],
  ["Xiamen", "CY", "USD 150", "USD 300"],
  ["In case both the origin port and the destination ports are outports both additional have to be added"],
];

const table1 = (headerTop: number, start: number) => `
  - sheet: ${SHEET}
    header_rows: [${headerTop}, ${headerTop + 1}]
    data: { start_row: ${start}, stop: { blank_rows: 1 } }
    ignore_columns: [{ col: B, reason: service term (CY) }, { col: D, reason: service term (CY) }]
    columns:
      origin: { header: Port of Loading, parse: place }
      destination: { header: Port of Destination, parse: place }
    unpivot:
      columns: { "20' / Dry": 22G1, "40' / Dry": 42G1, "40' HC / Dry": 45G1, "40' HC / Reefer": 45R1 }
      charge: { code: OF, category: FREIGHT, basis: PER_CONTAINER, description: Basic ocean rate }`;

const MAPPING = `# Aurora Shipping's FAK tariff Asia → Europe, as Linkport receives it (golden sheet G01).
mapping: linkport/aurora-fak
# v2 (P2a review): declares three_digit_group — "USD 2,950" is 2950 here, never 2.950.
# v3 (P2a final review): the remarks cell the subject-to charges come from, as confirmed (confirmed_sources).
version: 3
match: { file: [xlsx], sheet: "^FAK", header_contains: [Port of Loading, Port of Destination] }
tariff:
  id: linkport-aurora-fak
  mode: FCL
  price_kind: BUY
  carrier: { const: Aurora Shipping }
  validity:
    from: { cell: A2, pattern: "valid from (.+?) /" }
    to: { cell: A2, pattern: "valid till (.+)$" }
tables:${table1(5, 7)}${table1(11, 13)}
subject_to:
  - { code: OBS, source: A17 }
  - { code: EES, source: A17 }
  - { code: THC, source: A17, resolution: { linked_tariff: linkport-local-charges } }
  - { code: PSS, source: A17 }
numbers: { decimal: ".", thousands: ",", three_digit_group: thousands }
places:
  aliases:
    China Main Ports: { group: CN_MAIN }
    South East Asia: { group: SEA_MAIN }
    North Europe Main Ports: { group: NEUR_MAIN }
    West Med Main Ports: { group: WMED_MAIN }
  groups:
    CN_MAIN: [CNSHA, CNNGB, CNSZX]
    SEA_MAIN: [SGSIN, MYPKG, THLCH]
    NEUR_MAIN: [NLRTM, BEANR, DEHAM]
    WMED_MAIN: [ITGOA, ESVLC]
  strip_markers: "\\\\(\\\\d+\\\\)"
ignore_cells:
  - { sheet: ${SHEET}, range: A1, reason: title }
  - { sheet: ${SHEET}, range: A4, reason: table title }
  - { sheet: ${SHEET}, range: A10, reason: table title }
  - { sheet: ${SHEET}, range: A16, reason: heading }
  - { sheet: ${SHEET}, range: A19:A23, reason: "port group definitions (the mapping's places.groups)" }
ignore_tables:
  - { sheet: ${SHEET}, range: A25:D29, reason: "outport additionals (an add-on table, research M20)" }
confirmed_sources:
  "${SHEET}!A17": { text: "The Basic Ocean Rate is subject to the following: OBS, EES, THC and PSS.", sha256: 4ba4abe44eb4c6ff107ed5feb5bfd0df67cef0918fa42eb17f42e63cd2726319 }
`;

const lines: GoldenLine[] = POD.flatMap(([, pod], d) => POL.flatMap(([, pol], p) => EQUIPMENT.map((equipment, e) => ({
  mode: "FCL", carrier: "Aurora Shipping", origin: { group: pol }, destination: { group: pod }, equipment, price_kind: "BUY" as const,
  valid_from: "2026-12-01", valid_to: "2027-02-28",
  charges: [{ code: "OF", basis: "PER_CONTAINER", currency: "USD", rate: String(RATES[d]![p]![e]! / 100) }],
}))));

export const G01: GoldenSheet = {
  id: "G01",
  title: "Carrier FAK tariff, two sub-tables, port groups, until further notice",
  source_name: "linkport-fak-asia-neur.xlsx",
  quirks: "ONE-FAK shape: merged two-row headers (20'/40'/40' HC over Dry/Reefer), two tables on one sheet, port groups with footnote markers, \"USD 2,950\" cells, validity once per sheet ending \"Until Further Notice\", subject-to remarks, an Outport Additionals add-on table",
  tenant: "linkport",
  as_of: "2026-11-27",
  catalog: { charge_codes: ["OF"], tariffs: ["linkport-local-charges"] },
  files: [{ name: "sheet.xlsx", kind: "xlsx", sheets: [{ name: SHEET, rows, merges: [...merges(5), ...merges(11)] }] }],
  mappings: { "mapping.yaml": MAPPING },
  lines,
  runs: [{
    name: "as sent, closed with the reviewer's valid_to 2027-02-28",
    file: "sheet.xlsx", mapping: "mapping.yaml", reviewer: { valid_to: "2027-02-28" },
    expect: {
      status: "blocked", preview_status: "blocked",
      codes: [
        `INGEST_UFN @${SHEET}!A2`,
        `INGEST_SUBJECT_TO_UNRESOLVED @${SHEET}!A17`, `INGEST_SUBJECT_TO_UNRESOLVED @${SHEET}!A17`, `INGEST_SUBJECT_TO_UNRESOLVED @${SHEET}!A17`,
        `INGEST_TABLE_IGNORED @${SHEET}!A25`,
      ],
      reconciliation: [table(SHEET, 1, { data_rows: 2, mapped: 2, lines: 8 }), table(SHEET, 2, { data_rows: 2, mapped: 2, lines: 8 })],
      lines: "canonical",
    },
  }],
};
