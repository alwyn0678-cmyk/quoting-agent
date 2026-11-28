import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { installUnlocodePorts } from "../../../core/src/places/locodes.js";
import { interpret, reconcileTable } from "../interpret.js";
import { parseMappingYaml } from "../mapping.js";
import { readRateFile } from "../read/index.js";
import { codesOf, importSheets } from "../testing/import.js";
import { scoreLines } from "../testing/score.js";
import { csvBytes, type CellSpec, type SheetSpec } from "../testing/workbook.js";

/** P2a A4: the interpreter's rules on small sheets — value states (D3), reconciliation (D4), the
 *  messiness patterns (M1–M19) and every mode's freight shape. Rates are invented. */

const HEAD = ["Carrier", "POL", "POD", "Valid to", "20DC", "40HC", "BAF"];
const ROW = (over: Partial<Record<number, CellSpec>> = {}): CellSpec[] => {
  const r: CellSpec[] = ["Northwind Lines", "Hamburg", "Shanghai", "31.03.2027", 1850, 3050, 420];
  for (const [i, v] of Object.entries(over)) r[Number(i)] = v ?? null;
  return r;
};
const fclSheet = (rows: CellSpec[][], extra: Partial<SheetSpec> = {}): SheetSpec[] => [{ name: "Rates", rows: [HEAD, ...rows], ...extra }];
const FCL = (patch = "", tablePatch = "") => `
mapping: test/fcl
version: 2
match: {}
tariff:
  id: t-fcl
  mode: FCL
  price_kind: BUY
  carrier: { column: carrier }
  currency: { const: USD }
  validity: { from: { const: "2026-12-01" }, to: { column: valid_to } }
tables:
  - sheet: Rates
    header_rows: [1]
    data: { start_row: 2, stop: { blank_rows: 1 } }
    columns:
      carrier: { header: Carrier }
      origin: { header: POL, parse: place }
      destination: { header: POD, parse: place }
      valid_to: { header: Valid to, parse: { date: [DMY] } }
${tablePatch}    unpivot:
      columns: { 20DC: 22G1, 40HC: 45G1 }
      charge: { code: OF, category: FREIGHT, basis: PER_CONTAINER }
    charges:
      - { header: BAF, code: BAF, category: SURCHARGE, basis: PER_CONTAINER }
numbers: { decimal: ",", thousands: "." }
tokens: { "incl.": INCLUDED, "on request": ON_REQUEST, "at cost": SUBJECT_TO }
${patch}`;
const CAT = { charge_codes: ["OF", "BAF", "ETS", "THC"] };
const run = (rows: CellSpec[][], patch = "", tablePatch = "", extra: Partial<SheetSpec> = {}, catalog = CAT) =>
  importSheets(fclSheet(rows, extra), FCL(patch, tablePatch), { catalog });

describe("value states (D3): number, included, not offered, on request, subject to", () => {
  it("a blank freight cell is no line; a blank surcharge is no charge; 'incl.' is recorded, not charged", async () => {
    const r = await run([ROW({ 5: null, 6: "incl." })]);
    expect(r.tariffs[0]!.lines.map((l) => [l.equipment, l.charges.map((c) => c.code)])).toEqual([["22G1", ["OF"]]]);
    expect(r.lines[0]!.included).toEqual(["BAF"]);
    const blankBaf = await run([ROW({ 6: null })]);
    expect(blankBaf.tariffs[0]!.lines.every((l) => l.charges.map((c) => c.code).join() === "OF")).toBe(true);
  });
  it("a row with no offered freight is SKIPPED (not_offered / on_request), never an error", async () => {
    const r = await run([ROW({ 4: null, 5: null }), ROW({ 2: "Ningbo", 4: "on request", 5: null })]);
    expect(r.rows.map((o) => o.status === "SKIPPED" && o.reason)).toEqual(["not_offered", "on_request"]);
    expect(r.tariffs).toEqual([]);
    expect(r.reconciliation[0]).toMatchObject({ data_rows: 2, mapped: 0, skipped: 2, balanced: true });
  });
  it("a surcharge on request makes its lines on request; 'at cost' (subject to) rejects the row and blocks", async () => {
    expect((await run([ROW({ 6: "on request" })])).rows[0]).toMatchObject({ status: "SKIPPED", reason: "on_request" });
    const r = await run([ROW({ 6: "at cost" })]);
    expect(r.rows[0]).toMatchObject({ status: "REJECTED", code: "INGEST_SUBJECT_TO_UNRESOLVED", cell: "Rates!G2" });
    expect(codesOf(r)).toEqual(["INGEST_SUBJECT_TO_UNRESOLVED @Rates!G2"]);
  });
});

describe("reconciliation (D4): every data row ends MAPPED, SKIPPED or REJECTED, and the counts add up", () => {
  it("mapped, skipped and rejected rows with their codes and cells; blank rows are not data", async () => {
    const r = await run([ROW(), ROW({ 2: "Shangai" }), ROW({ 1: "Bremerhaven", 4: null, 5: null })]);
    expect(r.reconciliation).toEqual([{
      sheet: "Rates", table: 1, data_rows: 3, mapped: 1, skipped: 1, rejected: 1, lines: 2,
      skipped_by_reason: { not_offered: 1 }, rejected_by_code: { INGEST_UNKNOWN_PLACE: 1 }, balanced: true,
    }]);
    expect(r.rows[1]).toEqual({ sheet: "Rates", table: 0, row: 3, status: "REJECTED", code: "INGEST_UNKNOWN_PLACE", cell: "Rates!C3" });
  });
});

describe("the reconciliation check itself", () => {
  const out = (row: number, lines: string[]) => ({ sheet: "S", table: 0, row, status: "MAPPED" as const, lines });
  const draft = (id: string) => ({ id }) as Parameters<typeof reconcileTable>[4][number];
  it("is unbalanced when a data row has no outcome, or the mapped rows' lines are not the lines produced", () => {
    expect(reconcileTable("S", 0, 2, [out(2, ["a"]), out(3, ["b"])], [draft("a"), draft("b")]).balanced).toBe(true);
    expect(reconcileTable("S", 0, 3, [out(2, ["a"]), out(3, ["b"])], [draft("a"), draft("b")]).balanced).toBe(false);
    expect(reconcileTable("S", 0, 2, [out(2, ["a"]), out(3, ["b"])], [draft("a")]).balanced).toBe(false);
  });
});

describe("validity (M8, M14, M19)", () => {
  it("rows that ended before the as-of date are SKIPPED(expired), reported once per table, and not imported", async () => {
    const rows = [ROW(), ROW({ 2: "Ningbo", 3: "20.11.2026" }), ROW({ 2: "Singapore", 3: "26.11.2026" })];
    const r = await importSheets(fclSheet(rows), FCL().replace(`{ const: "2026-12-01" }`, `{ const: "2026-10-01" }`), { catalog: CAT });
    expect(r.rows.map((o) => o.status === "SKIPPED" ? o.reason : o.status)).toEqual(["MAPPED", "expired", "expired"]);
    expect(codesOf(r)).toEqual(["INGEST_EXPIRED_ROWS @Rates!D3"]);
    expect(r.issues[0]!.message).toMatch(/2 row\(s\) of table 1 ended before 2026-11-27 .*rows 3, 4/);
    expect(r.tariffs[0]!.lines.every((l) => l.destination && "unlocode" in l.destination && l.destination.unlocode === "CNSHA")).toBe(true);
  });
  it("'Until Further Notice' is INGEST_UFN on a row kept open-ended; a blank end is INGEST_NO_VALIDITY and rejects the row with the cell", async () => {
    const r = await run([ROW({ 3: "Until Further Notice" }), ROW({ 2: "Ningbo", 3: null })]);
    const outcomes = r.rows.map((o) => (o.status === "REJECTED" ? [o.code, o.cell] : o.status));
    expect(outcomes).toEqual(["MAPPED", ["INGEST_NO_VALIDITY", "Rates!D3"]]);
    expect(codesOf(r)).toEqual(["INGEST_NO_VALIDITY @Rates!D3", "INGEST_UFN @Rates!D2"]);
    expect(r.tariffs[0]!.lines.map((l) => [l.valid_from, l.valid_to])).toEqual([["2026-12-01", undefined], ["2026-12-01", undefined]]);
  });
  it("an out-of-range serial in a validity cell (123456789) is INGEST_UNPARSEABLE_CELL, never a crash", async () => {
    const serial = FCL().replace("{ date: [DMY] }", "{ date: [DMY, excel_serial] }");
    const r = await importSheets(fclSheet([ROW({ 3: 123456789 })]), serial, { catalog: CAT });
    expect(codesOf(r)).toEqual(["INGEST_UNPARSEABLE_CELL @Rates!D2"]);
  });
  it("a numeric date under an undeclared order is INGEST_DATE_ORDER_UNDECLARED, never guessed", async () => {
    const serialOnly = FCL().replace("{ date: [DMY] }", "{ date: [excel_serial] }");
    const r = await importSheets(fclSheet([ROW({ 3: "03/31/2027" })]), serialOnly, { catalog: CAT });
    expect(codesOf(r)).toEqual(["INGEST_DATE_ORDER_UNDECLARED @Rates!D2"]);
  });
});

describe("a charge column declaring blank: zero (P2a review)", () => {
  it("reads a blank cell as a zero charge on its lines, never as unparseable", async () => {
    const zero = FCL().replace("{ header: BAF, code: BAF, category: SURCHARGE, basis: PER_CONTAINER }",
      "{ header: BAF, code: BAF, category: SURCHARGE, basis: PER_CONTAINER, blank: zero }");
    const r = await importSheets(fclSheet([ROW({ 6: null }), ROW({ 1: "Bremerhaven" })]), zero, { catalog: CAT });
    expect(codesOf(r)).toEqual([]);
    const baf = r.tariffs[0]!.lines.map((l) => l.charges.find((c) => c.code === "BAF")?.rate);
    expect(baf).toEqual(["0", "0", "420", "420"]);
  });
});

describe("currencies (M4) and numbers (M5)", () => {
  it("a cell's own currency beats the default; a currency column that disagrees with the cell is a conflict", async () => {
    const own = await run([ROW({ 4: "EUR 1.650,00" })]);
    expect(own.tariffs[0]!.lines[0]!.charges[0]).toMatchObject({ rate: "1650.00", currency: "EUR" });
    const head = [...HEAD, "Cur"];
    const sheets = [{ name: "Rates", rows: [head, [...ROW({ 4: "EUR 1.650,00" }), "USD"]] }];
    const r = await importSheets(sheets, FCL("", "      currency: { header: Cur }\n"), { catalog: CAT });
    expect(codesOf(r)).toEqual(["INGEST_CURRENCY_CONFLICT @Rates!E2"]);
  });
});

describe("a lone separator before three digits is ambiguous in a cell (P2a review)", () => {
  it("de text '2,950' in a 20DC cell rejects its row with INGEST_NUMBER_AMBIGUOUS and the cell; the declaration reads it", async () => {
    const r = await run([ROW({ 4: "2,950" }), ROW({ 1: "Bremerhaven" })]);
    expect(codesOf(r)).toEqual(["INGEST_NUMBER_AMBIGUOUS @Rates!E2"]);
    expect(r.rows.map((o) => o.status)).toEqual(["REJECTED", "MAPPED"]);
    const decimal = FCL().replace(`thousands: "." }`, `thousands: ".", three_digit_group: decimal }`);
    const declared = await importSheets(fclSheet([ROW({ 4: "2,950" })]), decimal, { catalog: CAT });
    expect([codesOf(declared), declared.tariffs[0]!.lines[0]!.charges[0]!.rate]).toEqual([[], "2.950"]);
  });
  it("en text '1.850' reads 1.85 or 1850: ambiguous; '1,850.00' is not", async () => {
    const en = FCL().replace(`numbers: { decimal: ",", thousands: "." }`, `numbers: { decimal: ".", thousands: "," }`);
    const r = await importSheets(fclSheet([ROW({ 4: "1.850" }), ROW({ 1: "Bremerhaven", 4: "1,850.00" })]), en, { catalog: CAT });
    expect([codesOf(r), r.tariffs[0]!.lines[0]!.charges[0]!.rate]).toEqual([["INGEST_NUMBER_AMBIGUOUS @Rates!E2"], "1850.00"]);
  });
  it("an air break header '+ 1.000 kg' in de is ambiguous: the table is fatal with that code, on the header cell", async () => {
    const head = ["Carrier", "POL", "POD", "Valid to", "NORM", "+ 1.000 kg"];
    const sheets = [{ name: "Rates", rows: [head, ["Kestrelline", "SIN", "FRA", "31.03.2027", "4,20", "2,40"]] }];
    const air = `
mapping: test/air-ambiguous
version: 1
match: {}
tariff: { id: t-air, mode: AIR, price_kind: BUY, carrier: { column: carrier }, currency: { const: USD },
          validity: { from: { const: "2026-12-01" }, to: { column: valid_to } } }
tables:
  - sheet: Rates
    header_rows: [1]
    data: { start_row: 2 }
    columns:
      carrier: { header: Carrier }
      origin: { header: POL, parse: place }
      destination: { header: POD, parse: place }
      valid_to: { header: Valid to, parse: { date: [DMY] } }
    breaks: { normal: { header: NORM }, columns: ["+ 1.000 kg"], charge: { code: FRT, category: FREIGHT, basis: PER_KG_CHARGEABLE } }
numbers: { decimal: ",", thousands: "." }
`;
    const r = await importSheets(sheets, air, { catalog: { charge_codes: ["FRT"] } });
    const rejected = r.rows.map((o) => o.status === "REJECTED" && o.code);
    expect([codesOf(r), rejected]).toEqual([["INGEST_NUMBER_AMBIGUOUS @Rates!F1"], ["INGEST_NUMBER_AMBIGUOUS"]]);
  });
});

describe("formulas are never evaluated (M13, G12)", () => {
  it("formulas: block — a formula in a read cell rejects its row (INGEST_FORMULA_CELL)", async () => {
    const r = await run([ROW({ 5: { formula: "E2*1.65", result: 3052.5 } })]);
    expect(r.rows[0]).toMatchObject({ status: "REJECTED", code: "INGEST_FORMULA_CELL", cell: "Rates!F2" });
    expect(r.issues[0]).toMatchObject({ code: "INGEST_FORMULA_CELL", severity: "block" });
  });
  it("formulas: cached — the stored result is used as it is and each such cell is reported", async () => {
    const r = await run([ROW({ 5: { formula: "E2*1.65", result: 999 } })], "formulas: cached\n");
    expect(r.tariffs[0]!.lines[1]!.charges[0]!.rate).toBe("999");
    expect(codesOf(r)).toEqual(["INGEST_FORMULA_CACHED @Rates!F2"]);
  });
});

describe("duplicates, unmapped columns, unknown codes and places", () => {
  it("two rows with the same key and overlapping validity are INGEST_DUPLICATE_IN_FILE; another carrier is not", async () => {
    const r = await run([ROW(), ROW({ 4: 1900 }), ROW({ 0: "Meridian Container Line" })]);
    expect(codesOf(r)).toEqual(["INGEST_DUPLICATE_IN_FILE @Rates!E3", "INGEST_DUPLICATE_IN_FILE @Rates!F3"]);
  });
  it("a new column nobody mapped blocks (INGEST_UNMAPPED_COLUMN); a header the mapping needs and the file lacks rejects every row", async () => {
    const extra = await importSheets([{ name: "Rates", rows: [[...HEAD, "PSS"], [...ROW(), 150]] }], FCL(), { catalog: CAT });
    expect(codesOf(extra)).toEqual(["INGEST_UNMAPPED_COLUMN @Rates!H1"]);
    const renamed = HEAD.map((h) => (h === "BAF" ? "BAF 20" : h));
    const missing = await importSheets([{ name: "Rates", rows: [renamed, ROW(), ROW({ 2: "Ningbo" })] }], FCL(), { catalog: CAT });
    expect(missing.rows.map((o) => o.status === "REJECTED" && o.code)).toEqual(["INGEST_MAPPING_MISMATCH", "INGEST_MAPPING_MISMATCH"]);
    expect(missing.issues.map((i) => i.message)).toContain("table 1 (charge BAF): no column is headed 'BAF'");
  });
  it("a charge code outside the tenant's catalogue is INGEST_UNKNOWN_CHARGE_CODE at its first cell", async () => {
    const r = await run([ROW()], "", "", {}, { charge_codes: ["OF"] });
    expect(codesOf(r)).toEqual(["INGEST_UNKNOWN_CHARGE_CODE @Rates!G2"]);
  });
});

describe("port codes beyond the curated list (C5): checked when the UN/LOCODE list is installed, said when not", () => {
  afterEach(() => installUnlocodePorts(null));
  const rows = [ROW({ 2: "SEGOT" }), ROW({ 2: "GENOA" }), ROW({ 2: "Shanghai" })];

  it("with the list: a listed code maps; a code-shaped word it lacks rejects its row (INGEST_UNKNOWN_PLACE, with the cell)", async () => {
    installUnlocodePorts([["SEGOT", "12345", "Göteborg"], ["ITGOA", "12345", "Genova"]]);
    const r = await run(rows);
    expect(r.rows.map((o) => o.status)).toEqual(["MAPPED", "REJECTED", "MAPPED"]);
    expect(codesOf(r)).toEqual(["INGEST_UNKNOWN_PLACE @Rates!C3"]);
  });
  it("without it: a code outside the curated list maps, with an acknowledgeable INGEST_PLACE_UNVERIFIED naming the cell", async () => {
    const r = await run(rows);
    expect(r.rows.map((o) => o.status)).toEqual(["MAPPED", "MAPPED", "MAPPED"]);
    expect(codesOf(r)).toEqual(["INGEST_PLACE_UNVERIFIED @Rates!C2", "INGEST_PLACE_UNVERIFIED @Rates!C3"]);
    expect(r.issues.every((i) => i.severity === "warn" && /run `npm run data:unlocode` to verify/.test(i.message))).toBe(true);
    expect(r.issues[1]!.message).toMatch(/^'GENOA' is not a curated port/);
  });
});

describe("sheets, tables and notes nobody mapped are reported (M2, M3, M12, M13)", () => {
  it("a hidden sheet is INGEST_HIDDEN_SHEET_IGNORED; another sheet with content is INGEST_TABLE_IGNORED; a declared 'Read me' is silent", async () => {
    const sheets: SheetSpec[] = [
      ...fclSheet([ROW()]), { name: "Old rates (do not use)", hidden: true, rows: [["2025"]] },
      { name: "Outport", rows: [["Outport Additionals"]] }, { name: "Read me", rows: [["How to read this sheet"]] },
    ];
    const r = await importSheets(sheets, FCL("ignore_sheets: [{ sheet: Read me, reason: instructions }]\n"), { catalog: CAT });
    expect(codesOf(r)).toEqual(["INGEST_HIDDEN_SHEET_IGNORED @Old rates (do not use)!A1", "INGEST_TABLE_IGNORED @Outport!A1"]);
  });
  it("content below a mapped table, and a declared add-on table, are INGEST_TABLE_IGNORED", async () => {
    const r = await run([ROW(), [], [], ["Outport Additionals"], ["Ningbo", 150]]);
    expect(codesOf(r)).toEqual(["INGEST_TABLE_IGNORED @Rates!A5"]);
    const ignored = "ignore_tables: [{ sheet: Rates, range: A5:B6, reason: add-on table (M20) }]\n";
    const declared = await run([ROW(), [], [], ["Outport Additionals"], ["Ningbo", 150]], ignored);
    expect(codesOf(declared)).toEqual(["INGEST_TABLE_IGNORED @Rates!A5"]);
    expect(declared.issues[0]!.message).toMatch(/add-on table/);
  });
  it("subject-to charges from the remarks: linked or not charged resolve; the rest block, each at its cell (G01)", async () => {
    const remarks = { name: "Remarks", rows: [["The Basic Ocean Rate is subject to OBS, EES, THC and PSS"]] };
    const sheets: SheetSpec[] = [...fclSheet([ROW()]), remarks];
    const patch = `subject_to:
  - { code: OBS, source: "Remarks!A1" }
  - { code: EES, source: "Remarks!A1" }
  - { code: THC, source: "Remarks!A1", resolution: { linked_tariff: aurora-local-charges } }
  - { code: PSS, source: "Remarks!A1", resolution: { not_charged: true } }
notes: [{ sheet: Remarks }]
confirmed_sources:
  "Remarks!A1": { text: "The Basic Ocean Rate is subject to OBS, EES, THC and PSS", sha256: ${createHash("sha256").update(remarks.rows[0]![0] as string).digest("hex")} }
`;
    const r = await importSheets(sheets, FCL(patch), { catalog: { ...CAT, tariffs: ["aurora-local-charges"] } });
    expect(codesOf(r)).toEqual(["INGEST_SUBJECT_TO_UNRESOLVED @Remarks!A1", "INGEST_SUBJECT_TO_UNRESOLVED @Remarks!A1"]);
    expect(r.issues.map((i) => i.message.match(/subject to (\w+)/)?.[1])).toEqual(["OBS", "EES"]);
  });
});

describe("a constant's source cell is checked against the text a person confirmed (P2a final review H1)", () => {
  const sha = (t: string) => createHash("sha256").update(t).digest("hex");
  const confirmed = (entries: Record<string, string>) =>
    `confirmed_sources:\n${Object.entries(entries).map(([cell, text]) => `  "${cell}": { text: ${JSON.stringify(text)}, sha256: ${sha(text)} }`).join("\n")}\n`;
  const ETS = "ETS EUR 12.00 per TEU on every container";
  const SUBJ = "The Basic Ocean Rate is subject to PSS";
  const constants = `constants:
  - { code: ETS, category: SURCHARGE, basis: PER_TEU, rate: "12", currency: EUR, source: "Remarks!A1" }
subject_to:
  - { code: PSS, source: "Remarks!A2", resolution: { not_charged: true } }
notes: [{ sheet: Remarks }]
`;
  const remarks = (a1: CellSpec, a2: CellSpec = SUBJ): SheetSpec => ({ name: "Remarks", rows: [[a1], [a2]] });
  const go = (a1: CellSpec, patch: string, a2?: CellSpec) =>
    importSheets([...fclSheet([ROW()]), remarks(a1, a2)], FCL(constants + patch), { catalog: CAT });

  it("the confirmed text: the constant joins its lines and nothing is raised (whitespace is normalised)", async () => {
    const r = await go(`  ETS  EUR 12.00 per TEU\non every container `, confirmed({ "Remarks!A1": ETS, "Remarks!A2": SUBJ }));
    expect(codesOf(r)).toEqual([]);
    expect(r.tariffs[0]!.lines.every((l) => l.charges.some((c) => c.code === "ETS" && c.rate === "12"))).toBe(true);
  });
  it("a changed cell blocks — INGEST_CONSTANT_SOURCE_CHANGED with the cell and the old → new text — for a constant and a subject-to note alike", async () => {
    const r = await go("ETS EUR 18.00 per TEU on every container", confirmed({ "Remarks!A1": ETS, "Remarks!A2": SUBJ }), "subject to PSS and EES");
    expect(codesOf(r)).toEqual(["INGEST_CONSTANT_SOURCE_CHANGED @Remarks!A1", "INGEST_CONSTANT_SOURCE_CHANGED @Remarks!A2"]);
    expect(r.issues.map((i) => [i.severity, i.message])).toEqual([
      ["block", `constant ETS: Remarks!A1 no longer reads as confirmed: '${ETS}' → 'ETS EUR 18.00 per TEU on every container'`],
      ["block", `subject-to PSS: Remarks!A2 no longer reads as confirmed: '${SUBJ}' → 'subject to PSS and EES'`],
    ]);
  });
  it("a source never confirmed blocks too, naming the text and sha256 a person would confirm", async () => {
    const r = await go(ETS, confirmed({ "Remarks!A2": SUBJ }));
    expect(codesOf(r)).toEqual(["INGEST_CONSTANT_SOURCE_CHANGED @Remarks!A1"]);
    expect(r.issues[0]!.message).toBe(`constant ETS: Remarks!A1 has no confirmed text in the mapping — once a person has checked the cell, `
      + `confirmed_sources: { "Remarks!A1": { text: ${JSON.stringify(ETS)}, sha256: ${sha(ETS)} } }`);
  });
  it("a line constant's note cell is checked the same way (tariff.line.sources)", async () => {
    const m = `${FCL().replace("tariff:\n", "tariff:\n  line: { transit_days: 30, sources: [\"Remarks!A1\"] }\n")}notes: [{ sheet: Remarks }]\n`
      + confirmed({ "Remarks!A1": "transit 30 days" });
    const at = (note: string) => importSheets([...fclSheet([ROW()]), { name: "Remarks", rows: [[note]] }], m, { catalog: CAT });
    expect(codesOf(await at("transit 30 days"))).toEqual([]);
    expect(codesOf(await at("transit 35 days"))).toEqual(["INGEST_CONSTANT_SOURCE_CHANGED @Remarks!A1"]);
  });
});

describe("air: N, M and Q-break columns, split airport cells (G05 shape)", () => {
  const AIR = (validity = `{ from: { const: "2026-12-01" }, to: { const: "2027-01-31" } }`) => `
mapping: test/air
version: 1
match: {}
tariff: { id: t-air, mode: AIR, price_kind: BUY, carrier: { const: Kestrelline Air Cargo },
          currency: { cell: A1, pattern: "rates in ([A-Z]{3})" }, validity: ${validity}, origin: { const: SIN } }
tables:
  - sheet: GCR
    header_rows: [3]
    data: { start_row: 4 }
    ignore_columns: [{ header: "№", reason: row number }, { header: Direction, reason: city names (the IATA column decides) }]
    columns: { destination: { header: IATA, parse: place, split: "/" } }
    breaks:
      normal: { header: NORM }
      min: { header: MIN }
      columns: ["+ 45 kg", "+ 100 kg", "+ 300 kg", "+ 500 kg", "+ 1000 kg"]
      charge: { code: FRT, category: FREIGHT, basis: PER_KG_CHARGEABLE }
numbers: { decimal: ",", thousands: "" }
ignore_cells: [{ sheet: GCR, range: A1, reason: title }]
`;
  const FRA: CellSpec[] = [1, "Singapore-Frankfurt", "FRA/HHN", "85,00", "4,20", "3,60", "3,10", "2,05", "2,10", "1,95"];
  const sheet = (row4: CellSpec[] = FRA): SheetSpec[] => [{
    name: "GCR",
    rows: [["rates in USD — valid from 01.12.2026"], [],
      ["№", "Direction", "IATA", "MIN", "NORM", "+ 45 kg", "+ 100 kg", "+ 300 kg", "+ 500 kg", "+ 1000 kg"],
      [1, "Singapore-London", "LHR/LGW", "85,00", "4,50", "3,80", "3,30", "2,90", "2,60", "2,40"], row4],
  }];
  it("one line per airport of a split cell; N is the rate, M the minimum, the headers the break minimums", async () => {
    const ams: CellSpec[] = [2, "Singapore-Amsterdam", "AMS", "80,00", "4,10", "3,50", "3,00", "2,70", "2,50", "2,30"];
    const r = await importSheets(sheet(ams), AIR(), { catalog: { charge_codes: ["FRT"] } });
    const br = (rates: string[]) => ["45", "100", "300", "500", "1000"].map((min_kg, i) => ({ min_kg, rate: rates[i]! }));
    const air = (dest: string, min: string, n: string, rates: string[]) => ({
      mode: "AIR", carrier: "Kestrelline Air Cargo", origin: { iata: "SIN" }, destination: { iata: dest }, price_kind: "BUY" as const,
      valid_from: "2026-12-01", valid_to: "2027-01-31",
      charges: [{ code: "FRT", basis: "PER_KG_CHARGEABLE", currency: "USD", rate: n, min, breaks: br(rates) }],
    });
    expect(scoreLines([
      air("LHR", "85.00", "4.50", ["3.80", "3.30", "2.90", "2.60", "2.40"]),
      air("LGW", "85.00", "4.50", ["3.80", "3.30", "2.90", "2.60", "2.40"]),
      air("AMS", "80.00", "4.10", ["3.50", "3.00", "2.70", "2.50", "2.30"]),
    ], r.tariffs)).toMatchObject({ precision: 1, recall: 1 });
    expect(r.rows[0]).toMatchObject({ status: "MAPPED", lines: ["t-air:t1r4c5s1", "t-air:t1r4c5s2"] });
    expect(codesOf(r)).toEqual([]);
  });
  it("a +500 rate above the +300 rate fails the strict loader: INGEST_LOADER_ERROR carries the line's cell, and that tariff is withheld", async () => {
    const r = await importSheets(sheet(), AIR(), { catalog: { charge_codes: ["FRT"] } });
    const e = r.issues.filter((i) => i.code === "INGEST_LOADER_ERROR");
    expect(e.map((i) => [i.cell, /break rates are not monotonic/.test(i.message)])).toEqual([["GCR!E5", true], ["GCR!E5", true]]);
    expect(r.tariffs).toEqual([]);
  });
  it("a blank break cell is that break not offered, warned on the cell; a declared token is silent (P2a review)", async () => {
    const ams = (plus500: CellSpec): CellSpec[] =>
      [2, "Singapore-Amsterdam", "AMS", "80,00", "4,10", "3,50", "3,00", "2,70", plus500, "2,30"];
    const r = await importSheets(sheet(ams(null)), AIR(), { catalog: { charge_codes: ["FRT"] } });
    expect(codesOf(r)).toEqual(["INGEST_BREAK_BLANK @GCR!I5"]);
    expect(r.issues[0]).toMatchObject({ severity: "warn", message: expect.stringMatching(/\+ 500 kg.*not offered/) });
    const ams5 = r.tariffs[0]!.lines.find((l) => "iata" in l.destination && l.destination.iata === "AMS")!;
    expect(ams5.charges[0]!.breaks!.map((b) => b.min_kg)).toEqual(["45", "100", "300", "1000"]);
    const token = await importSheets(sheet(ams("n/a")), `${AIR()}tokens: { "n/a": NOT_OFFERED }\n`, { catalog: { charge_codes: ["FRT"] } });
    expect(codesOf(token)).toEqual([]);
  });
  it("valid from with no end (UZ-GCR shape) is INGEST_NO_VALIDITY on every row", async () => {
    const r = await importSheets(sheet(), AIR(`{ from: { const: "2026-12-01" } }`), { catalog: { charge_codes: ["FRT"] } });
    expect(r.rows.map((o) => o.status === "REJECTED" && o.code)).toEqual(["INGEST_NO_VALIDITY", "INGEST_NO_VALIDITY"]);
  });
});

describe("LCL: one freight column per W/M with a minimum (G04 shape)", () => {
  const LCL = (minUnit: string) => `
mapping: test/lcl
version: 1
match: {}
tariff: { id: t-lcl, mode: LCL, price_kind: BUY, carrier: { const: Straits Express Line },
          validity: { from: { const: "2026-12-01" }, to: { const: "2027-02-28" } } }
tables:
  - sheet: LCL
    header_rows: [1]
    data: { start_row: 2 }
    columns: { origin: { header: POL, parse: place }, destination: { header: POD, parse: place }, currency: { header: Currency } }
    freight: { header: Rate W/M, min: { header: Min }, min_unit: ${minUnit}, charge: { code: OF, category: FREIGHT, basis: PER_WM } }
numbers: { decimal: ".", thousands: "," }
`;
  const rows: CellSpec[][] = [
    ["POL", "POD", "Rate W/M", "Min", "Currency"], ["NLRTM", "SGSIN", 48, "USD 65", "USD"], ["NLRTM", "CNSHA", 52, "1 cbm", "USD"],
  ];
  it("a money minimum is read as money; '1 cbm' becomes rate × 1 only when the mapping declares min_unit: wm", async () => {
    const r = await importSheets([{ name: "LCL", rows }], LCL("wm"), { catalog: { charge_codes: ["OF"] } });
    expect(r.tariffs[0]!.lines.map((l) => [l.destination, l.charges[0]!.rate, l.charges[0]!.min, l.charges[0]!.currency])).toEqual([
      [{ unlocode: "SGSIN" }, "48", "65", "USD"], [{ unlocode: "CNSHA" }, "52", "52", "USD"],
    ]);
    const money = await importSheets([{ name: "LCL", rows }], LCL("money"), { catalog: { charge_codes: ["OF"] } });
    expect(money.rows[1]).toMatchObject({ status: "REJECTED", code: "INGEST_UNPARSEABLE_CELL", cell: "LCL!D3" });
  });
});

describe("FTL from a Windows-1252 semicolon CSV (G09 shape)", () => {
  const FTL = (validity: string) => `
mapping: test/ftl
version: 1
match: { file: [csv] }
csv: { delimiter: ";", encoding: windows-1252 }
tariff: { id: t-ftl, mode: FTL, price_kind: BUY, carrier: { const: Heidewind Transport }, currency: { const: EUR }, validity: ${validity} }
tables:
  - sheet: csv
    header_rows: [1]
    data: { start_row: 2 }
    ignore_columns: [{ header: Bemerkung, reason: free text }]
    columns:
      origin: { header: Von PLZ, parse: place }
      destination: { header: Nach PLZ, parse: place }
      valid_to: { header: Gültig bis, parse: { date: [DMY] } }
    freight: { header: Preis je LKW, charge: { code: TRK, category: FREIGHT, basis: PER_TRUCK } }
numbers: { decimal: ",", thousands: "." }
tokens: { "auf Anfrage": ON_REQUEST }
places: { aliases: { "20": HW-20, "80": HW-80, "60": HW-60 } }
zones:
  - table: HW-PLZ2
    const:
      - { id: HW-20, country: DE, prefix_len: 2, prefixes: ["20"] }
      - { id: HW-60, country: DE, prefix_len: 2, prefixes: ["60"] }
      - { id: HW-80, country: DE, prefix_len: 2, prefixes: ["80"] }
`;
  const text = "Von PLZ;Nach PLZ;Preis je LKW;Gültig bis;Bemerkung\r\n"
    + "20;80;1.234,50;31.03.2027;\r\n20;60;auf Anfrage;31.03.2027;Kühlware\r\n";
  const go = async (validity: string) => {
    const dialect = { csv: { delimiter: ";", encoding: "windows-1252" } } as const;
    const read = await readRateFile({ name: "elbkai-ftl-lanes.csv", bytes: csvBytes(text, "windows-1252") }, dialect);
    const m = parseMappingYaml(FTL(validity));
    if (!read.ok || !m.ok) throw new Error("setup");
    return interpret(read.grid, m.mapping, { tenantId: "elbkai", asOf: "2026-11-27", catalog: { charge_codes: ["TRK"] } });
  };
  it("with no valid-from the rows are INGEST_NO_VALIDITY; with the mapping's, one PER_TRUCK line and one row on request", async () => {
    const none = await go("{ to: { column: valid_to } }");
    expect(none.rows.map((o) => o.status === "REJECTED" && o.code)).toEqual(["INGEST_NO_VALIDITY", "INGEST_NO_VALIDITY"]);
    const r = await go(`{ from: { const: "2026-12-01" }, to: { column: valid_to } }`);
    const lines = r.tariffs[0]!.lines.map((l) => [l.origin, l.destination, l.charges[0]!.basis, l.charges[0]!.rate]);
    expect(lines).toEqual([[{ zone: "HW-20" }, { zone: "HW-80" }, "PER_TRUCK", "1234.50"]]);
    expect(r.rows[1]).toMatchObject({ status: "SKIPPED", reason: "on_request" });
    expect(r.tariffs[0]!.lines[0]!.source_ref).toMatch(/ · csv!C2 · test\/ftl@1$/);
    expect(codesOf(r)).toEqual([]);
  });
});
