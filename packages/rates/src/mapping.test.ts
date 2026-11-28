import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  mappingFingerprint, mappingToJson, matchMapping, parseMappingJson, parseMappingYaml, selectMapping, type MappingResult, type MappingSpec,
} from "./mapping.js";
import { readRateFile } from "./read/index.js";
import { xlsxBytes } from "./testing/workbook.js";

/** P2a A2: the mapping template (research D2) — one strict schema for its YAML and JSON forms, and the
 *  `match` fingerprint that says which sheets a saved template is for. */

/** The research's D2 example, with its single `table` written as the one-element `tables` list. */
const D2_YAML = `
mapping: elbkai/meridian-fcl          # one per partner layout; version bump = re-run eval gate
version: 4
match: { file: [xlsx, csv], sheet: "^FCL", header_contains: [POL, POD, 40HC] }
tariff:
  id: elbkai-fcl
  mode: FCL
  price_kind: BUY
  carrier: { column: carrier }
  currency: { cell: B2, pattern: "Währung: ([A-Z]{3})" }
  validity: { from: { column: valid_from }, to: { column: valid_to }, ufn: block }
tables:
  - sheet: FCL Q1
    header_rows: [4, 5]
    data: { start_row: 6, stop: { blank_rows: 2 } }
    skip_rows: [{ col: A, regex: "^\\\\*{3}", reason: note }]
    ignore_columns: [{ header: "Int. Kosten", reason: internal }]
    columns:
      carrier:     { header: Carrier }
      origin:      { header: [POL, "Port of loading"], parse: place }
      destination: { header: [POD], parse: place }
      valid_from:  { header: ["Valid from"], parse: { date: [DMY, excel_serial] } }
      valid_to:    { header: ["Valid to", Expiry], parse: { date: [DMY, excel_serial] } }
    unpivot:
      columns: { 20DC: 22G1, 40DC: 42G1, 40HC: 45G1 }
      charge: { code: OF, category: FREIGHT, basis: PER_CONTAINER }
    charges:
      - { header: ["BAF 20"], code: BAF, category: SURCHARGE, basis: PER_CONTAINER, equipment: [22G1] }
      - { header: ["BAF 40"], code: BAF, category: SURCHARGE, basis: PER_CONTAINER, equipment: [42G1, 45G1] }
constants:
  - { code: ETS, category: SURCHARGE, basis: PER_TEU, rate: "12", currency: EUR, source: "Remarks!A30" }
numbers: { decimal: ",", thousands: ".", strip: ["USD", "EUR", "€"] }
tokens: { "incl.": INCLUDED, "inkl.": INCLUDED, "": NOT_OFFERED, "n/a": NOT_OFFERED, "auf Anfrage": ON_REQUEST }
places: { aliases: { Hamburg: DEHAM, Shanghai: CNSHA }, strip_markers: "[*†]|\\\\(\\\\d+\\\\)" }
formulas: block
`;

const ok = (r: MappingResult): MappingSpec => {
  if (!r.ok) throw new Error(r.issues.map((i) => i.message).join("; "));
  return r.mapping;
};
const errors = (r: MappingResult): string => (r.ok ? "" : r.issues.map((i) => `${i.code} ${i.message}`).join("\n"));

describe("the D2 mapping spec parses from YAML into one validated, defaulted form", () => {
  it("the research's example reads as written: header rows, unpivot to ISO codes, scoped charges, constants, locale, tokens", () => {
    const m = ok(parseMappingYaml(D2_YAML));
    expect([m.mapping, m.version, m.formulas, m.tariff.priority]).toEqual(["elbkai/meridian-fcl", 4, "block", 0]);
    const t = m.tables[0]!;
    expect([t.sheet, t.layout, t.header_rows, t.data]).toEqual(["FCL Q1", "rows", [4, 5], { start_row: 6, stop: { blank_rows: 2 } }]);
    expect(t.unpivot!.columns).toEqual({ "20DC": "22G1", "40DC": "42G1", "40HC": "45G1" });
    expect(t.charges.map((c) => [c.header, c.equipment])).toEqual([[["BAF 20"], ["22G1"]], [["BAF 40"], ["42G1", "45G1"]]]);
    expect(t.columns.origin).toMatchObject({ header: ["POL", "Port of loading"], parse: "place", blank: "not_offered" });
    expect(t.columns.carrier!.parse).toBe("text");
    expect(t.skip_rows).toEqual([{ col: "A", regex: "^\\*{3}", reason: "note" }]);
    expect(m.numbers).toEqual({ decimal: ",", thousands: ".", strip: ["USD", "EUR", "€"] });
    expect(m.tokens).toMatchObject({ "": "NOT_OFFERED", "incl.": "INCLUDED", "auf Anfrage": "ON_REQUEST" });
    expect(m.places.aliases).toEqual({ Hamburg: "DEHAM", Shanghai: "CNSHA" });
    expect(m.constants[0]).toMatchObject({ code: "ETS", basis: "PER_TEU", rate: "12", source: "Remarks!A30" });
  });

  it("the JSON form stored in the database parses back to the same spec", () => {
    const m = ok(parseMappingYaml(D2_YAML));
    expect(ok(parseMappingJson(mappingToJson(m)))).toEqual(m);
  });
});

describe("a mapping that does not validate is INGEST_MAPPING_INVALID, naming the path", () => {
  const withTable = (patch: string) => D2_YAML.replace("    header_rows: [4, 5]\n", `    header_rows: [4, 5]\n${patch}`);
  it("an unknown key is an error, never silently dropped", () => {
    expect(errors(parseMappingYaml(D2_YAML.replace("formulas: block", "formulae: block")))).toMatch(/INGEST_MAPPING_INVALID .*formulae/);
    expect(errors(parseMappingYaml(withTable("    colums: {}\n")))).toMatch(/tables\.0.*colums/);
  });
  it("two day/month orders for one column are refused: a date is never read two ways", () => {
    const twoOrders = D2_YAML.replace("{ date: [DMY, excel_serial] } }\n      valid_to", "{ date: [DMY, MDY] } }\n      valid_to");
    expect(errors(parseMappingYaml(twoOrders))).toMatch(/at most one day\/month order/);
  });
  it("equipment outside the core ISO table, a bad regex, a bad charge code, a column both by header and letter", () => {
    expect(errors(parseMappingYaml(D2_YAML.replace("40HC: 45G1", "40HC: 40HC")))).toMatch(/ISO 6346/);
    expect(errors(parseMappingYaml(D2_YAML.replace("regex: \"^\\\\*{3}\"", "regex: \"([\"")))).toMatch(/valid regular expression/);
    const lowerCode = D2_YAML.replace("code: BAF, category: SURCHARGE, basis: PER_CONTAINER, equipment: [22G1]",
      "code: baf, category: SURCHARGE, basis: PER_CONTAINER, equipment: [22G1]");
    expect(errors(parseMappingYaml(lowerCode))).toMatch(/upper-case/);
    const twoLocators = D2_YAML.replace("carrier:     { header: Carrier }", "carrier:     { header: Carrier, col: A }");
    expect(errors(parseMappingYaml(twoLocators))).toMatch(/exactly one of header and col/);
  });
  it("a tariff field naming an undeclared column, a table with no freight shape, and a missing tariff id", () => {
    const undeclared = D2_YAML.replace("carrier: { column: carrier }", "carrier: { column: transit_days }");
    expect(errors(parseMappingYaml(undeclared))).toMatch(/names column 'transit_days'/);
    const unknownRole = D2_YAML.replace("carrier:     { header: Carrier }", "carrier_name: { header: Carrier }");
    expect(errors(parseMappingYaml(unknownRole))).toMatch(/tables\.0\.columns/);
    expect(errors(parseMappingYaml(D2_YAML.replace("mode: FCL", "mode: AIR")))).toMatch(/an unpivot table does not fit mode AIR/);
    const noFreight = D2_YAML.replace(/    unpivot:\n.*\n.*\n/, "");
    expect(errors(parseMappingYaml(noFreight))).toMatch(/exactly one of unpivot, freight, breaks, bands, band_columns and long/);
    expect(errors(parseMappingYaml(D2_YAML.replace("  id: elbkai-fcl\n", "")))).toMatch(/id is required/);
  });
  it("YAML syntax errors, aliases (entity expansion) and duplicate keys are refused before the schema runs", () => {
    expect(errors(parseMappingYaml("mapping: [unclosed"))).toMatch(/INGEST_MAPPING_INVALID yaml:/);
    expect(errors(parseMappingYaml(`${D2_YAML}\nanchors: &a [1]\nmore: *a\n`))).toMatch(/yaml:.*[Aa]lias/);
    expect(errors(parseMappingYaml(`${D2_YAML}\nversion: 5\n`))).toMatch(/yaml:.*unique|yaml:.*[Dd]uplicate/);
  });
  it("numbers.three_digit_group is decimal or thousands, declared explicitly (P2a review)", () => {
    const declare = (v: string) =>
      parseMappingYaml(D2_YAML.replace(`strip: ["USD", "EUR", "€"] }`, `strip: ["USD", "EUR", "€"], three_digit_group: ${v} }`));
    expect(ok(declare("thousands")).numbers.three_digit_group).toBe("thousands");
    expect(ok(parseMappingYaml(D2_YAML)).numbers.three_digit_group).toBeUndefined();
    expect(errors(declare("guess"))).toMatch(/numbers\.three_digit_group/);
  });
});

describe("confirmed_sources: the text a person confirmed each constant's source cell from (P2a final review H1)", () => {
  const sha = (t: string) => createHash("sha256").update(t).digest("hex");
  const TEXT = "ETS EUR 12 per TEU";
  const withConfirmed = (entry: string) => `${D2_YAML}confirmed_sources:\n  ${entry}\n`;
  it("an entry is the cell (Sheet!A1), its normalised text and that text's sha256; the JSON form keeps them", () => {
    const m = ok(parseMappingYaml(withConfirmed(`"Remarks!A30": { text: "${TEXT}", sha256: ${sha(TEXT)} }`)));
    expect(m.confirmed_sources).toEqual({ "Remarks!A30": { text: TEXT, sha256: sha(TEXT) } });
    expect(ok(parseMappingJson(mappingToJson(m)))).toEqual(m);
    expect(ok(parseMappingYaml(D2_YAML)).confirmed_sources).toEqual({});
  });
  it("a sha256 that is not its text's, a text that is not normalised, or a cell without its sheet is refused", () => {
    expect(errors(parseMappingYaml(withConfirmed(`"Remarks!A30": { text: "${TEXT}", sha256: ${sha("ETS EUR 18 per TEU")} }`))))
      .toMatch(/confirmed_sources\.Remarks!A30.*sha256 of its text/);
    expect(errors(parseMappingYaml(withConfirmed(`"Remarks!A30": { text: " ${TEXT}", sha256: ${sha(` ${TEXT}`)} }`))))
      .toMatch(/confirmed_sources\.Remarks!A30.*normalised/);
    expect(errors(parseMappingYaml(withConfirmed(`"A30": { text: "${TEXT}", sha256: ${sha(TEXT)} }`)))).toMatch(/confirmed_sources/);
  });
});

describe("match: the layout fingerprint", () => {
  const fclSheet = async (name: string, headers: string[]) =>
    (await readRateFile({ name: "elbkai-fcl-q1.xlsx", bytes: await xlsxBytes([{ name, rows: [[], [], [], [], headers] }]) }));
  const gridOf = async (name: string, headers: string[]) => {
    const r = await fclSheet(name, headers);
    if (!r.ok) throw new Error("read");
    return r.grid;
  };

  it("a sheet whose name and header words match fits; a missing header word, another sheet name or file kind does not", async () => {
    const m = ok(parseMappingYaml(D2_YAML));
    expect(matchMapping(m, await gridOf("FCL Q1", ["Carrier", "POL", "POD", " 40hc "]))).toEqual({ ok: true });
    const noWord = matchMapping(m, await gridOf("FCL Q1", ["Carrier", "POL", "POD", "40' HC"]));
    expect(noWord).toEqual({ ok: false, reasons: ["no cell reads '40HC' in the first 50 rows"] });
    const otherSheet = matchMapping(m, await gridOf("Tarif", ["POL", "POD", "40HC"]));
    const reasons = [expect.stringMatching(/no sheet name matches/), expect.anything(), expect.anything(), expect.anything()];
    expect(otherSheet).toMatchObject({ ok: false, reasons });
    const otherKind = matchMapping({ match: { file: ["csv"] } }, await gridOf("FCL", []));
    expect(otherKind).toEqual({ ok: false, reasons: ["file kind xlsx is not csv"] });
  });

  it("the fingerprint hashes the match block, stable under key order and changed by any rule", () => {
    const a = mappingFingerprint({ match: { file: ["xlsx"], sheet: "^FCL", header_contains: ["POL"] } });
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(mappingFingerprint({ match: { header_contains: ["POL"], sheet: "^FCL", file: ["xlsx"] } })).toBe(a);
    expect(mappingFingerprint({ match: { file: ["xlsx"], sheet: "^FCL", header_contains: ["POD"] } })).not.toBe(a);
  });

  it("selecting a saved mapping: exactly one fits, none fits, or several fit (never a guess)", async () => {
    const m = ok(parseMappingYaml(D2_YAML));
    const other = { ...m, mapping: "elbkai/other", match: { sheet: "^Tarif$" } };
    const twin = { ...m, mapping: "elbkai/twin" };
    const g = await gridOf("FCL Q1", ["POL", "POD", "40HC"]);
    expect(selectMapping(g, [m, other])).toEqual({ kind: "one", mapping: m });
    expect(selectMapping(g, [other])).toEqual({ kind: "none" });
    expect(selectMapping(g, [m, twin])).toEqual({ kind: "ambiguous", mappings: ["elbkai/meridian-fcl@4", "elbkai/twin@4"] });
  });
});
