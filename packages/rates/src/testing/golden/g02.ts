import type { ChargeWire, RateLineWire } from "../../../../core/src/tariff/model.js";
import type { ImportTariff } from "../../tariff.js";
import type { CellSpec } from "../workbook.js";
import { pick, rng, table, type GoldenLine, type GoldenSheet } from "./kit.js";

/**
 * G02 `linkport-northwind-ratesheet.xlsx` (research golden set; MSK-RS shape; M3 M6 M8 M16). Carrier Northwind
 * Lines. Tabs "BAS + Surcharges", "Changed Corridors", "Abbreviations", "T&C". Long format, one row per charge:
 * Receipt · Delivery · Equipment ("20DRY", "40HDRY") · Commodity FAK · Effective/Expiry "01-Dec-2026" ·
 * Inclusive Surcharges "BAF, LSS" · Charge · Currency · Amount. 10 lines (CNSHA→NLRTM, CNNGB→NLRTM, CNSHA→DEHAM,
 * SGSIN→NLRTM, VNSGN→BEANR × 22G1/45G1), each OF + EBS + ETS with BAF/LSS included. Raises nothing. Oracle:
 * our diff against G02-prev (the previous version of this sheet) equals the sheet's own Changed Corridors tab.
 * Rates INVENTED (seeded).
 */

const BAS = "BAS + Surcharges";
const LANES = [["Shanghai", "CNSHA", "Rotterdam", "NLRTM"], ["Ningbo", "CNNGB", "Rotterdam", "NLRTM"], ["Shanghai", "CNSHA", "Hamburg", "DEHAM"],
  ["Singapore", "SGSIN", "Rotterdam", "NLRTM"], ["Ho Chi Minh City", "VNSGN", "Antwerp", "BEANR"]] as const;
const EQUIPMENT = [["20DRY", "22G1"], ["40HDRY", "45G1"]] as const;
const CHARGES = [["BAS", "OF", "USD"], ["EBS", "EBS", "USD"], ["ETS", "ETS", "EUR"]] as const;

const r = rng(2);
/** Whole currency units per lane × equipment × charge. */
const AMOUNTS = LANES.map(() => {
  const of20 = pick(r, 1350, 1750, 25);
  const ebs = pick(r, 55, 85, 5);
  const ets = pick(r, 18, 26);
  return [[of20, ebs, ets], [of20 + pick(r, 900, 1200, 25), ebs * 2, ets * 2]];
});
/** What changed against the previous version: [lane, equipment, charge, previous amount] — each within 25 %. */
const CHANGES: [number, number, number, number][] = [
  [0, 1, 0, AMOUNTS[0]![1]![0]! - 150], [1, 0, 0, AMOUNTS[1]![0]![0]! + 50],
  [3, 1, 1, AMOUNTS[3]![1]![1]! - 10], [4, 0, 2, AMOUNTS[4]![0]![2]! - 1],
];

const rows: CellSpec[][] = [
  ["Northwind Lines — Rate Sheet (customer: Linkport Forwarding), version 2"],
  [],
  ["Receipt", "Delivery", "Equipment", "Commodity", "Effective", "Expiry", "Inclusive Surcharges", "Charge", "Currency", "Amount"],
  ...LANES.flatMap(([from, , to], l) => EQUIPMENT.flatMap(([eq], e) => CHARGES.map(([charge, , currency], c): CellSpec[] =>
    [from, to, eq, "FAK", "01-Dec-2026", "28-Feb-2027", "BAF, LSS", charge, currency, AMOUNTS[l]![e]![c]!]))),
];
const corridors: CellSpec[][] = [
  ["Changed Corridors — all port pairs that have had a change vs the previous version sent (ocean freight, effective/expiry date or surcharge amount)"],
  [],
  ["Receipt", "Delivery", "Equipment", "Charge", "Previous", "New", "Delta"],
  ...CHANGES.map(([l, e, c, prev]): CellSpec[] => {
    const now = AMOUNTS[l]![e]![c]!;
    return [LANES[l]![0], LANES[l]![2], EQUIPMENT[e]![0], CHARGES[c]![0], prev, now, now - prev];
  }),
];

const MAPPING = `# Northwind Lines' customer rate sheet (MSK-RS shape), as Linkport receives it (golden sheet G02).
mapping: linkport/northwind-ratesheet
version: 1
match: { file: [xlsx], sheet: "^BAS \\\\+ Surcharges$", header_contains: [Receipt, Delivery, Charge, Amount] }
tariff:
  id: linkport-northwind
  mode: FCL
  price_kind: BUY
  carrier: { const: Northwind Lines }
  validity: { from: { column: valid_from }, to: { column: valid_to } }
tables:
  - sheet: ${BAS}
    header_rows: [3]
    data: { start_row: 4, stop: { blank_rows: 1 } }
    ignore_columns: [{ header: Commodity, reason: FAK only }]
    columns:
      origin: { header: Receipt, parse: place }
      destination: { header: Delivery, parse: place }
      equipment: { header: Equipment, parse: equipment }
      valid_from: { header: Effective, parse: { date: [DMY] } }
      valid_to: { header: Expiry, parse: { date: [DMY] } }
      currency: { header: Currency }
    included: { header: Inclusive Surcharges, codes: { BAF: BAF, LSS: LSS } }
    long:
      code: { header: Charge }
      amount: { header: Amount }
      freight: BAS
      charges:
        BAS: { code: OF, category: FREIGHT, basis: PER_CONTAINER, description: Basic ocean freight }
        EBS: { code: EBS, category: SURCHARGE, basis: PER_CONTAINER, description: Emergency bunker surcharge }
        ETS: { code: ETS, category: SURCHARGE, basis: PER_CONTAINER, description: EU ETS surcharge }
numbers: { decimal: ".", thousands: "," }
equipment: { aliases: { 20DRY: 22G1, 40HDRY: 45G1 } }
ignore_sheets:
  - { sheet: Changed Corridors, reason: "the carrier's own diff against its previous sheet" }
  - { sheet: Abbreviations, reason: glossary }
  - { sheet: T&C, reason: terms and conditions }
ignore_cells: [{ sheet: ${BAS}, range: A1, reason: title }]
`;

const charge = (c: number, amount: number): ChargeWire => {
  const [, code, currency] = CHARGES[c]!;
  const description = { OF: "Basic ocean freight", EBS: "Emergency bunker surcharge", ETS: "EU ETS surcharge" }[code];
  return { id: code, code, description, category: code === "OF" ? "FREIGHT" : "SURCHARGE", basis: "PER_CONTAINER", rate: String(amount), currency };
};

const lines: GoldenLine[] = LANES.flatMap(([, pol, , pod], l) => EQUIPMENT.map(([, iso], e) => ({
  mode: "FCL", carrier: "Northwind Lines", origin: { unlocode: pol }, destination: { unlocode: pod }, equipment: iso, price_kind: "BUY" as const,
  valid_from: "2026-12-01", valid_to: "2027-02-28", included: ["BAF", "LSS"],
  charges: CHARGES.map(([, code, currency], c) => ({ code, basis: "PER_CONTAINER", currency, rate: String(AMOUNTS[l]![e]![c]!) })),
})));

/** G02-prev: the previous version of this sheet as Linkport's active snapshot (same validity, four amounts different). */
const PREVIOUS: ImportTariff = {
  id: "linkport-northwind", tenant_id: "linkport", version: "m1-g02-prev", source: { kind: "rate-import", ref: "sha256:g02-prev" },
  valid_from: "2026-12-01", valid_to: "2027-02-28", port_groups: {},
  lines: LANES.flatMap(([, pol, , pod], l) => EQUIPMENT.map(([, iso], e): RateLineWire => ({
    id: `linkport-northwind:prev:${pol}-${pod}-${iso}`, offer_id: "NORTHWIND_LINES", mode: "FCL", carrier: "Northwind Lines",
    origin: { unlocode: pol }, destination: { unlocode: pod }, equipment: iso, priority: 0, valid_from: "2026-12-01", valid_to: "2027-02-28", price_kind: "BUY",
    charges: CHARGES.map((_, c) => charge(c, CHANGES.find(([cl, ce, cc]) => cl === l && ce === e && cc === c)?.[3] ?? AMOUNTS[l]![e]![c]!)),
    source_ref: `sha256:g02-prev · ${BAS}!J${4 + (l * 2 + e) * 3} · linkport/northwind-ratesheet@1`,
  }))),
};

export const G02: GoldenSheet = {
  id: "G02",
  title: "Carrier customer rate sheet, long format, with its own Changed Corridors tab",
  source_name: "linkport-northwind-ratesheet.xlsx",
  quirks: "MSK-RS shape: four tabs, one row per charge (BAS, EBS, ETS), carrier equipment spellings 20DRY/40HDRY, \"01-Dec-2026\" dates, an Inclusive Surcharges column \"BAF, LSS\", and the carrier's Changed Corridors tab against its previous version",
  tenant: "linkport",
  as_of: "2026-11-27",
  catalog: { charge_codes: ["OF", "EBS", "ETS"] },
  files: [{
    name: "sheet.xlsx", kind: "xlsx", sheets: [
      { name: BAS, rows },
      { name: "Changed Corridors", rows: corridors },
      { name: "Abbreviations", rows: [["BAS", "Basic ocean freight"], ["EBS", "Emergency bunker surcharge"], ["ETS", "EU emissions trading surcharge"], ["BAF", "Bunker adjustment factor"], ["LSS", "Low sulphur surcharge"]] },
      { name: "T&C", rows: [["Effective period, unless overridden in a future rate sheet. The price calculation date must fall inside it."], ["Inclusive Surcharges are included within the BAS rate."]] },
    ],
  }],
  mappings: { "mapping.yaml": MAPPING },
  previous: { "previous.json": [PREVIOUS] },
  lines,
  runs: [{
    name: "against G02-prev, the previous version",
    file: "sheet.xlsx", mapping: "mapping.yaml", previous: "previous.json",
    expect: {
      status: "ready", codes: [],
      reconciliation: [table(BAS, 1, { data_rows: 30, mapped: 30, lines: 10 })],
      lines: "canonical",
      diff_counts: { ADDED: 0, REMOVED: 0, CHANGED: 4, VALIDITY_ONLY: 0, UNCHANGED: 26 },
    },
  }],
  oracle: {
    run: "against G02-prev, the previous version", sheet: "Changed Corridors", header_row: 3,
    places: { Shanghai: "CNSHA", Ningbo: "CNNGB", Singapore: "SGSIN", "Ho Chi Minh City": "VNSGN", Rotterdam: "NLRTM", Hamburg: "DEHAM", Antwerp: "BEANR" },
    equipment: { "20DRY": "22G1", "40HDRY": "45G1" },
    charges: { BAS: "OF", EBS: "EBS", ETS: "ETS" },
  },
};
