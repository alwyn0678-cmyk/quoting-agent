import { describe, expect, it } from "vitest";
import { loadTariff } from "../../../core/src/tariff/model.js";
import { parseMappingYaml } from "../mapping.js";
import { codesOf, importSheets } from "../testing/import.js";
import { scoreLines } from "../testing/score.js";
import { G03_SHEETS, G03_MAPPING, G03_CATALOG, G03_EXPECTED, G03_HANSE } from "../testing/golden/g03.js";

/**
 * Golden sheet G03 (research golden set): `elbkai-fcl-q1.xlsx`, a German forwarder's wide FCL buy sheet
 * — carriers per row, "Währung: USD" in B2, the header on row 5, a hidden column K "Int. Kosten", ports
 * with markers ("Ningbo*"), dates mixing Excel serials and "31.01.2027", BAF "incl." on the Hanse rows,
 * 40DC blank on two lanes, and a merged note row 14 stating a GRI amount. Rates are invented.
 * It must map to 25 lines (9 rows × 3 equipment − 2 blanks) with precision = recall = 100 %, raise
 * INGEST_HIDDEN_COLUMN_IGNORED and INGEST_NOTE_WITH_AMOUNT, and skip row 14 as a note.
 */

describe("G03 elbkai-fcl-q1.xlsx — the German forwarder's wide FCL sheet", () => {
  it("maps to the 25 canonical lines with precision = recall = 100 %", async () => {
    const r = await importSheets(G03_SHEETS, G03_MAPPING, { catalog: G03_CATALOG, fileName: "elbkai-fcl-q1.xlsx" });
    expect(r.tariffs).toHaveLength(1);
    const score = scoreLines(G03_EXPECTED, r.tariffs);
    expect(score).toEqual({ precision: 1, recall: 1, missing: [], unexpected: [] });
    expect(G03_EXPECTED).toHaveLength(25);
  });

  it("raises exactly the planted codes: the hidden column K and the note with an amount", async () => {
    const r = await importSheets(G03_SHEETS, G03_MAPPING, { catalog: G03_CATALOG });
    expect(codesOf(r)).toEqual(["INGEST_HIDDEN_COLUMN_IGNORED @FCL Q1!K5", "INGEST_NOTE_WITH_AMOUNT @FCL Q1!A14"]);
    expect(r.issues.every((i) => i.severity === "warn")).toBe(true);
  });

  it("reconciles: 10 data rows = 9 mapped (25 lines) + row 14 skipped as a note", async () => {
    const r = await importSheets(G03_SHEETS, G03_MAPPING, { catalog: G03_CATALOG });
    expect(r.reconciliation).toEqual([{
      sheet: "FCL Q1", table: 1, data_rows: 10, mapped: 9, skipped: 1, rejected: 0, lines: 25,
      skipped_by_reason: { note: 1 }, rejected_by_code: {}, balanced: true,
    }]);
    expect(r.rows.find((o) => o.row === 14)).toEqual({ sheet: "FCL Q1", table: 0, row: 14, status: "SKIPPED", reason: "note" });
    const perRow = r.rows.filter((o) => o.status === "MAPPED").map((o) => (o.status === "MAPPED" ? o.lines.length : 0));
    expect(perRow).toEqual([3, 3, 2, 3, 3, 2, 3, 3, 3]);
  });

  it("the Hanse lines carry no BAF charge and record BAF as included on the freight's receipt", async () => {
    const r = await importSheets(G03_SHEETS, G03_MAPPING, { catalog: G03_CATALOG });
    const hanse = r.tariffs[0]!.lines.filter((l) => l.carrier === G03_HANSE);
    expect(hanse).toHaveLength(8);
    expect(hanse.every((l) => !l.charges.some((c) => c.code === "BAF"))).toBe(true);
    const ids = new Set(hanse.map((l) => l.id));
    expect(r.lines.filter((p) => ids.has(p.line_id)).every((p) => p.included.join() === "BAF")).toBe(true);
    expect(r.lines.filter((p) => !ids.has(p.line_id)).every((p) => p.included.length === 0)).toBe(true);
  });

  it("every line's receipt is sha256 · sheet!cell · mapping@version, and each charge keeps its own cell", async () => {
    const r = await importSheets(G03_SHEETS, G03_MAPPING, { catalog: G03_CATALOG });
    const t = r.tariffs[0]!;
    const first = t.lines[0]!;
    expect(first.source_ref).toMatch(/^sha256:[0-9a-f]{64} · FCL Q1!G6 · elbkai\/fcl-wide@2$/);
    const p = r.lines.find((x) => x.line_id === first.id)!;
    expect(p.charges).toEqual({ OF: "FCL Q1!G6", BAF: "FCL Q1!J6", ETS: "FCL Q1!M6" });
    expect(p.validity).toEqual({ from: "FCL Q1!E6", to: "FCL Q1!F6" });
    expect([t.tenant_id, t.source.kind, t.valid_from, t.valid_to]).toEqual(["elbkai", "rate-import", "2027-01-01", "2027-03-31"]);
    expect(loadTariff(t).ok).toBe(true);
    const offers = new Set(["NORTHWIND_LINES", "HANSE_OCEAN_CARRIERS", "MERIDIAN_CONTAINER_LINE"]);
    expect(new Set(t.lines.map((l) => l.offer_id))).toEqual(offers);
  });
});

describe("mapping ranges are capped before anything is allocated (P2a review)", () => {
  const ranged = (range: string) => G03_MAPPING.replace("ignore_cells: [{ sheet: FCL Q1, range: A1, reason: title }]",
    `ignore_cells: [{ sheet: FCL Q1, range: "${range}", reason: title }]`);
  const errors = (yaml: string) => {
    const m = parseMappingYaml(yaml);
    return m.ok ? [] : m.issues.map((i) => `${i.code} ${i.message}`);
  };

  it("a range of more cells than the largest sheet read (5,000 × 256) is INGEST_MAPPING_INVALID: A1:XFD1048576, A1:ZZ20000", () => {
    for (const range of ["A1:XFD1048576", "A1:ZZ20000"]) {
      const invalid = expect.stringMatching(/^INGEST_MAPPING_INVALID ignore_cells\.0\.range: .*at most 1280000 cells/);
      expect(errors(ranged(range))).toEqual([invalid]);
    }
    const notes = G03_MAPPING.replace("ignore_cells:", `notes: [{ sheet: FCL Q1, range: "A1:XFD1048576" }]\nignore_cells:`);
    expect(errors(notes)).toEqual([expect.stringMatching(/^INGEST_MAPPING_INVALID notes\.0\.range/)]);
  });

  it("a range within the cap but past the sheet, or an end row far past it, is read only over the sheet's used area", async () => {
    const t0 = Date.now();
    const wide = await importSheets(G03_SHEETS, ranged("A1:IV5000"), { catalog: G03_CATALOG });
    const farEnd = G03_MAPPING.replace("data: { start_row: 6, stop: { blank_rows: 2 } }", "data: { start_row: 6, end_row: 900000000 }");
    const deep = await importSheets(G03_SHEETS, farEnd, { catalog: G03_CATALOG });
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(wide.tariffs[0]!.lines).toHaveLength(25);
    expect(deep.tariffs[0]!.lines).toHaveLength(25);
  });
});
