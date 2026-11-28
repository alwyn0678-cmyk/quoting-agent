import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import { describe, expect, it, vi } from "vitest";
import { readRateFile, READ_LIMITS, type ReadResult } from "./index.js";
import { cellAt, textAt, type Grid } from "./grid.js";
import { WORKSHEET_OPEN, csvBytes, deflateChunks, deflateWithFill, xlsxBytes, xmlPackage, zipBytes } from "../testing/workbook.js";

/** P2a A1: files become a grid — sheets, hidden flags, merges, raw text and types — after the file
 *  checks, and nothing in a file is ever executed. */

const grid = (r: ReadResult): Grid => {
  if (!r.ok) throw new Error(r.issues.map((i) => `${i.code}: ${i.message}`).join("; "));
  return r.grid;
};
const codes = (r: ReadResult): string[] => (r.ok ? [] : r.issues.map((i) => i.code));
const sheet = (g: Grid, name: string) => g.sheets.find((s) => s.name === name)!;
const UTF8_CSV = { csv: { delimiter: ",", encoding: "utf-8" } } as const;

describe(".xlsx reads into a grid", () => {
  it("a merged two-row header keeps its range, and the merged-over cell shows the origin's text", async () => {
    const g = grid(await readRateFile({ name: "one-fak.xlsx", bytes: await xlsxBytes([{
      name: "FAK", rows: [["20'", null, "40' HC"], ["Dry", "Reefer", "Dry"]], merges: ["A1:B1"],
    }]) }));
    const s = sheet(g, "FAK");
    expect(s.merges).toEqual(["A1:B1"]);
    expect(cellAt(s, 1, 2)).toMatchObject({ address: "B1", type: "merge", text: "", mergeOrigin: "A1" });
    expect([textAt(s, 1, 1), textAt(s, 1, 2), textAt(s, 2, 2), textAt(s, 1, 3)]).toEqual(["20'", "20'", "Reefer", "40' HC"]);
  });

  it("hidden columns, rows and sheets (hidden or very hidden) are flagged, not dropped", async () => {
    const g = grid(await readRateFile({ name: "elbkai.xlsx", bytes: await xlsxBytes([
      {
        name: "FCL", rows: [["POL", "POD", "Int. Kosten"], ["Hamburg", "Shanghai", 120], ["old", "row", 1]],
        hiddenCols: ["C"], hiddenRows: [3],
      },
      { name: "Old rates (do not use)", hidden: true, rows: [["POL"]] },
      { name: "VH", hidden: "veryHidden", rows: [["x"]] },
    ]) }));
    expect(g.sheets.map((s) => [s.name, s.hidden])).toEqual([["FCL", false], ["Old rates (do not use)", true], ["VH", true]]);
    const s = sheet(g, "FCL");
    expect([...s.hiddenCols]).toEqual([3]);
    expect([...s.hiddenRows]).toEqual([3]);
    expect(textAt(s, 2, 3)).toBe("120");
  });

  it("a formula cell keeps its formula text and cached result; nothing is evaluated", async () => {
    const g = grid(await readRateFile({ name: "adversarial.xlsx", bytes: await xlsxBytes([{
      name: "Rates", cells: {
        B7: 100,
        C7: { formula: "B7*0.9", result: 12.5 }, // a cached value that is NOT B7 × 0.9: it is kept as stored
        D7: { formula: "HYPERLINK(\"http://example.invalid\",\"x\")" },
        E7: { formula: "cmd|' /C calc'!A0", result: "0" },
      },
    }]) }));
    const s = sheet(g, "Rates");
    expect(cellAt(s, 7, 3)).toMatchObject({ type: "formula", formula: "B7*0.9", text: "12.5", resultType: "number" });
    expect(cellAt(s, 7, 4)).toMatchObject({ type: "formula", text: "" });
    expect(cellAt(s, 7, 5)).toMatchObject({ type: "formula", formula: "cmd|' /C calc'!A0" });
  });

  it("numbers keep their plain spelling, date cells read as YYYY-MM-DD, and each cell has its type", async () => {
    const g = grid(await readRateFile({ name: "types.xlsx", bytes: await xlsxBytes([{
      name: "T", rows: [[46388, { date: "2027-01-31" }, 30.57, true, "USD 10,000", " Ningbo* "]],
    }]) }));
    const s = sheet(g, "T");
    expect([1, 2, 3, 4, 5, 6].map((c) => [cellAt(s, 1, c)!.type, cellAt(s, 1, c)!.text])).toEqual([
      ["number", "46388"], ["date", "2027-01-31"], ["number", "30.57"], ["boolean", "true"],
      ["string", "USD 10,000"], ["string", " Ningbo* "],
    ]);
    expect([s.rowCount, s.colCount]).toEqual([1, 6]);
  });

  it("the grid carries the file's name, kind, size and sha256", async () => {
    const bytes = await xlsxBytes([{ name: "S", rows: [["a"]] }]);
    const g = grid(await readRateFile({ name: "rates.xlsx", bytes }));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    expect(g.file).toEqual({ name: "rates.xlsx", kind: "xlsx", bytes: bytes.length, sha256 });
  });
});

describe(".csv reads with a declared delimiter and encoding", () => {
  it("a Windows-1252 semicolon CSV with decimal commas: umlauts decode and numbers stay raw text", async () => {
    const text = "Von PLZ;Nach PLZ;Preis je LKW;Gültig bis;Bemerkung\r\n"
      + "20;80;1.234,50;31.12.2026;\r\n21;81;0,55;31.12.2026;auf Anfrage\r\n";
    const dialect = { csv: { delimiter: ";", encoding: "windows-1252" } } as const;
    const g = grid(await readRateFile({ name: "heidewind-ftl.csv", bytes: csvBytes(text, "windows-1252") }, dialect));
    expect(g.file.kind).toBe("csv");
    const s = g.sheets[0]!;
    expect([s.name, s.hidden, s.rowCount, s.colCount]).toEqual(["csv", false, 3, 5]);
    const texts = [textAt(s, 1, 4), textAt(s, 2, 3), textAt(s, 3, 3), textAt(s, 3, 5)];
    expect(texts).toEqual(["Gültig bis", "1.234,50", "0,55", "auf Anfrage"]);
    expect(cellAt(s, 2, 3)!.type).toBe("string");
    expect(cellAt(s, 2, 5)).toBeUndefined();
  });

  it("quoted fields hold the delimiter, line breaks and doubled quotes; a UTF-8 BOM is dropped", async () => {
    const text = "﻿Orig,Dest,Remark\n\"SIN\",FRA,\"via DXB, \"\"daily\"\"\nsecond line\"\n";
    const s = grid(await readRateFile({ name: "air.csv", bytes: csvBytes(text) }, UTF8_CSV)).sheets[0]!;
    expect([textAt(s, 1, 1), textAt(s, 2, 1), textAt(s, 2, 3)]).toEqual(["Orig", "SIN", "via DXB, \"daily\"\nsecond line"]);
  });

  it("bytes that are not valid in the declared encoding, an unterminated quote, or no declared dialect are unreadable", async () => {
    const bad = new Uint8Array([0x4f, 0x72, 0x69, 0x67, 0x0a, 0xc3, 0x28]);
    expect(codes(await readRateFile({ name: "x.csv", bytes: bad }, UTF8_CSV))).toEqual(["INGEST_FILE_UNREADABLE"]);
    expect(codes(await readRateFile({ name: "x.csv", bytes: csvBytes("a,\"b\n") }, UTF8_CSV))).toEqual(["INGEST_FILE_UNREADABLE"]);
    expect(codes(await readRateFile({ name: "x.csv", bytes: csvBytes("a,b\n") }))).toEqual(["INGEST_FILE_UNREADABLE"]);
  });
});

describe("file checks run before anything is opened, each with its named code", () => {
  const junk = new Uint8Array([1, 2, 3, 4]);
  it(".xlsm and other macro or legacy formats are refused by extension, before the bytes are looked at", async () => {
    for (const name of ["rates.xlsm", "rates.XLSM", "rates.xltm", "rates.xlam", "rates.xlsb", "rates.xls", "rates.pdf", "rates"]) {
      expect(codes(await readRateFile({ name, bytes: junk }))).toEqual(["INGEST_FILE_TYPE"]);
    }
  });
  it("an .xlsx whose package holds a VBA project is a macro workbook and is refused before it is opened", async () => {
    const bytes = zipBytes([{ name: "[Content_Types].xml" }, { name: "xl/workbook.xml" }, { name: "xl/vbaProject.bin" }]);
    expect(codes(await readRateFile({ name: "renamed.xlsx", bytes }))).toEqual(["INGEST_FILE_TYPE"]);
  });
  it("bytes that do not match the extension: not a zip, a zip that is not a workbook, a zip or binary named .csv", async () => {
    expect(codes(await readRateFile({ name: "rates.xlsx", bytes: csvBytes("POL,POD\n") }))).toEqual(["INGEST_FILE_SIGNATURE"]);
    const notWorkbook = zipBytes([{ name: "word/document.xml" }]);
    expect(codes(await readRateFile({ name: "rates.xlsx", bytes: notWorkbook }))).toEqual(["INGEST_FILE_SIGNATURE"]);
    const dialect = { csv: { delimiter: ",", encoding: "utf-8" } } as const;
    for (const bytes of [await xlsxBytes([{ name: "S" }]), new Uint8Array([0x61, 0x00, 0x62])]) {
      expect(codes(await readRateFile({ name: "rates.csv", bytes }, dialect))).toEqual(["INGEST_FILE_SIGNATURE"]);
    }
  });
  const [fileMb, unzippedMb] = [READ_LIMITS.maxFileBytes / 1024 / 1024, READ_LIMITS.maxUnzippedBytes / 1024 / 1024];
  it(`a file over ${fileMb} MB is too big; a package declaring more than ${unzippedMb} MB unzipped is too large`, async () => {
    const big = new Uint8Array(READ_LIMITS.maxFileBytes + 1);
    expect(codes(await readRateFile({ name: "big.csv", bytes: big }, UTF8_CSV))).toContain("INGEST_FILE_TOO_BIG");
    const sheet = { name: "xl/worksheets/sheet1.xml", declaredSize: READ_LIMITS.maxUnzippedBytes + 1 };
    const bomb = zipBytes([{ name: "[Content_Types].xml" }, { name: "xl/workbook.xml" }, sheet]);
    expect(codes(await readRateFile({ name: "bomb.xlsx", bytes: bomb }))).toEqual(["INGEST_TOO_LARGE"]);
  });
  const [maxRows, maxCols] = [READ_LIMITS.maxRowsPerSheet, READ_LIMITS.maxColsPerSheet];
  it(`more than ${maxRows} rows or ${maxCols} columns on a sheet is too large; no grid is returned`, async () => {
    const rows = Array.from({ length: READ_LIMITS.maxRowsPerSheet + 1 }, (_, i) => [`r${i}`]);
    const tallBytes = await xlsxBytes([{ name: "Rates", rows: [["ok"]] }, { name: "Second", rows }]);
    const tall = await readRateFile({ name: "g12.xlsx", bytes: tallBytes });
    expect(tall.ok).toBe(false);
    expect(codes(tall)).toEqual(["INGEST_TOO_LARGE"]);
    const wideRow = Array.from({ length: READ_LIMITS.maxColsPerSheet + 1 }, () => "x");
    const wide = await readRateFile({ name: "wide.xlsx", bytes: await xlsxBytes([{ name: "W", rows: [wideRow] }]) });
    expect(codes(wide)).toEqual(["INGEST_TOO_LARGE"]);
    const csv = rows.map((r) => r[0]).join("\n");
    expect(codes(await readRateFile({ name: "tall.csv", bytes: csvBytes(csv) }, UTF8_CSV))).toEqual(["INGEST_TOO_LARGE"]);
  });
  it("a corrupt workbook is unreadable, never a crash", async () => {
    const bytes = zipBytes([{ name: "[Content_Types].xml", data: "<not xml" }, { name: "xl/workbook.xml", data: "garbage" }]);
    expect(codes(await readRateFile({ name: "corrupt.xlsx", bytes }))).toEqual(["INGEST_FILE_UNREADABLE"]);
  });
});

describe("the package is opened by this code first, within its caps, before exceljs sees a byte (P2a review)", () => {
  const MB = 1024 * 1024;
  const end = "<sheetData/></worksheet>";
  const read = (bytes: Uint8Array) => readRateFile({ name: "bomb.xlsx", bytes });

  it("a zip whose headers lie (312 KB declaring 1000 bytes, inflating to 300 MB) is too large, and memory stays bounded", async () => {
    const sheetEntry = { data: deflateWithFill(WORKSHEET_OPEN, 300 * MB, end), deflated: true, declaredSize: 1000 };
    const bytes = xmlPackage({ sheetEntry });
    expect(bytes.length).toBeLessThan(400 * 1024);
    const before = process.memoryUsage().rss;
    const r = await read(bytes);
    const grew = (process.memoryUsage().rss - before) / MB;
    expect(codes(r)).toEqual(["INGEST_TOO_LARGE"]);
    expect(r.ok ? "" : r.issues[0]!.message).toMatch(/xl\/worksheets\/sheet1\.xml inflates past/);
    expect(grew).toBeLessThan(120); // the review measured 759 MB RSS before the cap
  });

  const [partMb, totalMb] = [READ_LIMITS.maxPartBytes / MB, READ_LIMITS.maxUnzippedBytes / MB];
  it(`each part is capped at ${partMb} MB and the parts at ${totalMb} MB together, inflated`, async () => {
    const fill = deflateWithFill("", 20 * MB, "");
    const part = (n: number) => ({ name: `xl/media/fill${n}.bin`, data: fill, deflated: true, declaredSize: 10 });
    expect(codes(await read(xmlPackage({ parts: [part(1), part(2)] })))).toEqual([]);
    const three = await read(xmlPackage({ parts: [part(1), part(2), part(3)] }));
    const why = three.ok ? "" : three.issues[0]!.message;
    expect([...codes(three), why]).toEqual(["INGEST_TOO_LARGE", expect.stringMatching(/inflate past 52428800 bytes in total/)]);
  });

  it("rows and columns are counted by content: a formatted empty row 6000 or a styled empty cell in column XFD is neither", async () => {
    const sheet = `<sheetData><row r="1"><c r="A1"><v>1</v></c><c r="XFD1" s="0"/></row>`
      + `<row r="6000" ht="20" customHeight="1"/></sheetData>`;
    const s = grid(await read(xmlPackage({ sheet }))).sheets[0]!;
    expect([s.rowCount, s.colCount, [...s.cells.keys()]]).toEqual([1, 1, ["A1"]]);
    const tall = `<sheetData><row r="1"><c r="A1"><v>1</v></c></row><row r="5001"><c r="A5001"><v>2</v></c></row></sheetData>`;
    expect(codes(await read(xmlPackage({ sheet: tall })))).toEqual(["INGEST_TOO_LARGE"]);
  });

  it("a VBA project is found by its content type or relationship type, whatever the part is called (entities decoded)", async () => {
    const part = { name: "xl/project.dat", data: "VBA-ish bytes" };
    const vbaRel = "http://schemas.microsoft.com/office/2006/relationships/vbaProject";
    const typed = (contentTypes: string) => xmlPackage({ parts: [part], contentTypes });
    const byType = typed(`<Override PartName="/xl/project.dat" ContentType="application/vnd.ms-office.vbaProject"/>`);
    const escaped = typed(`<Default Extension="dat" ContentType="application/vnd.ms-office.vba&#80;roject"/>`);
    const byRel = xmlPackage({ parts: [part], rels: `<Relationship Id="rId9" Type="${vbaRel}" Target="project.dat"/>` });
    for (const bytes of [byType, escaped, byRel]) expect(codes(await read(bytes))).toEqual(["INGEST_FILE_TYPE"]);
  });

  it("ranges exceljs would expand cell by cell are bounded before it runs: a merge, a column definition, a defined name", async () => {
    const merge = (ref: string) =>
      `<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData><mergeCells count="1"><mergeCell ref="${ref}"/></mergeCells>`;
    expect(codes(await read(xmlPackage({ sheet: merge("A1:B2") })))).toEqual([]);
    for (const ref of ["A1:IV5000", "A1:XFD1048576", "A1:&#88;FD1048576"]) {
      expect(codes(await read(xmlPackage({ sheet: merge(ref) })))).toEqual(["INGEST_TOO_LARGE"]);
    }
    const cols = `<cols><col min="1" max="2000000000" width="9"/></cols><sheetData/>`;
    expect(codes(await read(xmlPackage({ sheet: cols })))).toEqual(["INGEST_TOO_LARGE"]);
    const names = `<definedNames><definedName name="all">S!$A$1:$XFD$1048576</definedName></definedNames>`;
    expect(codes(await read(xmlPackage({ workbook: names })))).toEqual(["INGEST_TOO_LARGE"]);
  });

  it("data validations, which the grid never reads, are not loaded: one over the whole sheet costs nothing", async () => {
    const dv = `<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>`
      + `<dataValidations count="1"><dataValidation type="whole" sqref="A1:XFD1048576">`
      + `<formula1>1</formula1></dataValidation></dataValidations>`;
    const t0 = Date.now();
    expect(grid(await read(xmlPackage({ sheet: dv }))).sheets[0]!.rowCount).toBe(1);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it("a package with two parts of one name, an encrypted part, or a directory that does not end at its end record is refused", async () => {
    const dup = xmlPackage({ parts: [{ name: "xl/workbook.xml", data: "<workbook/>" }] });
    expect(codes(await read(dup))).toEqual(["INGEST_FILE_SIGNATURE"]);
    const encrypted = new Uint8Array(xmlPackage());
    const view = new DataView(encrypted.buffer);
    for (let i = 0; i + 4 <= encrypted.length; i++) if (view.getUint32(i, true) === 0x02014b50) view.setUint16(i + 8, 1, true);
    expect(codes(await read(encrypted))).toEqual(["INGEST_FILE_SIGNATURE"]);
    const shifted = new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...xmlPackage()]);
    expect(codes(await read(shifted))).toEqual(["INGEST_FILE_SIGNATURE"]);
  });
});

describe("the caps are per workbook, counted in the XML before exceljs loads anything (P2a final review M2)", () => {
  const MB = 1024 * 1024;
  const read = (bytes: Uint8Array) => readRateFile({ name: "probe.xlsx", bytes });
  /** RSS growth and time of one read, and whether exceljs was asked to load anything. */
  async function measured(bytes: Uint8Array): Promise<{ r: ReadResult; mb: number; ms: number; loaded: boolean }> {
    const load = vi.spyOn(ExcelJS.Workbook.prototype, "xlsx", "get");
    try {
      const [before, t0] = [process.memoryUsage().rss, Date.now()];
      const r = await read(bytes);
      return { r, mb: (process.memoryUsage().rss - before) / MB, ms: Date.now() - t0, loaded: load.mock.calls.length > 0 };
    } finally {
      load.mockRestore();
    }
  }
  const why = (r: ReadResult) => (r.ok ? "" : r.issues.map((i) => i.message).join("; "));
  const mergedSheet = (count: number) => '<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>'
    + `<mergeCells count="${count}">${Array.from({ length: count }, (_, i) => `<mergeCell ref="A${1 + i * 200}:Y${200 + i * 200}"/>`).join("")}</mergeCells>`;

  it(`merged cells: at most ${READ_LIMITS.maxMergedCells} across the workbook — 50 sheets × 50,000 (a 20 KB file the review measured at +1.3 GB) are refused cheaply`, async () => {
    const bytes = xmlPackage({ sheets: Array.from({ length: 50 }, () => mergedSheet(10)) });
    expect(bytes.length).toBeLessThan(64 * 1024); // stored, not deflated (the review's copy: 19.6 KB)
    const { r, mb, ms, loaded } = await measured(bytes);
    expect([codes(r), why(r), loaded]).toEqual([["INGEST_TOO_LARGE"], expect.stringMatching(/merged ranges cover more than 50000 cells across the workbook/), false]);
    expect(mb).toBeLessThan(60);
    expect(ms).toBeLessThan(1000);
    expect(codes(await read(xmlPackage({ sheets: [mergedSheet(5), mergedSheet(5)] })))).toEqual([]); // 50,000 in all: at the cap
    expect(codes(await read(xmlPackage({ sheets: [mergedSheet(5), mergedSheet(5), mergedSheet(1)] })))).toEqual(["INGEST_TOO_LARGE"]);
  });

  it(`rows: at most ${READ_LIMITS.maxRowElements} <row> elements across the workbook — a 494,331-row sheet is refused before exceljs, within a measured RSS bound`, async () => {
    const ROWS = 494_331; // the review's many_rows.xlsx: 2.4 MB, +907 MB RSS in exceljs before the per-sheet count refused it
    const chunks = function* () {
      yield WORKSHEET_OPEN + "<sheetData>";
      for (let r = 1; r <= ROWS; r += 10_000) {
        yield Array.from({ length: Math.min(10_000, ROWS - r + 1) }, (_, k) => `<row r="${r + k}"><c r="A${r + k}"><v>1</v></c></row>`).join("");
      }
      yield "</sheetData></worksheet>";
    };
    const bytes = xmlPackage({ sheetEntry: { data: deflateChunks(chunks()), deflated: true } });
    const { r, mb, loaded } = await measured(bytes);
    expect([codes(r), why(r), loaded]).toEqual([["INGEST_TOO_LARGE"], expect.stringMatching(/494331 rows in the workbook's sheet XML \(at most 50000, formatted empty rows included\)/), false]);
    expect(mb).toBeLessThan(150);
    const split = (n: number) => `<sheetData>${Array.from({ length: n }, (_, i) => `<row r="${i + 1}"/>`).join("")}</sheetData>`;
    expect(codes(await read(xmlPackage({ sheets: [split(25_000), split(25_000)] })))).toEqual([]); // formatted empty rows, 50,000 in all
    expect(codes(await read(xmlPackage({ sheets: [split(25_000), split(25_001)] })))).toEqual(["INGEST_TOO_LARGE"]);
  });

  it(`cells: at most ${READ_LIMITS.maxCellElements} <c> elements across the workbook, before exceljs`, async () => {
    const cells = (rows: number) => `<sheetData>${Array.from({ length: rows }, (_, r) => `<row r="${r + 1}">${
      Array.from({ length: 50 }, (_, c) => `<c r="${c < 26 ? "" : "A"}${String.fromCharCode(65 + (c % 26))}${r + 1}"><v>1</v></c>`).join("")}</row>`).join("")}</sheetData>`;
    const { r, loaded } = await measured(xmlPackage({ sheets: [cells(2_500), cells(2_501)] }));
    expect([codes(r), why(r), loaded]).toEqual([["INGEST_TOO_LARGE"], expect.stringMatching(/250050 cells in the workbook's sheet XML \(at most 250000\)/), false]);
  });

  it(`defined names: at most ${READ_LIMITS.maxDefinedNameCells} cells across all of them — ten whole-sheet names (+1.2 GB before) are refused`, async () => {
    const names = (n: number, ref: string) => `<definedNames>${Array.from({ length: n }, (_, i) => `<definedName name="N${i}">S!${ref}</definedName>`).join("")}</definedNames>`;
    const { r, mb, loaded } = await measured(xmlPackage({ workbook: names(10, "$A$1:$IV$5000") }));
    expect([codes(r), why(r), loaded]).toEqual([["INGEST_TOO_LARGE"], expect.stringMatching(/defined names cover more than 500000 cells/), false]);
    expect(mb).toBeLessThan(60);
    expect(codes(await read(xmlPackage({ workbook: names(2, "$A$1:$Y$5000") })))).toEqual([]); // two print areas of 125,000 cells
  });
});

describe("a formula cell is one whatever its <f> element looks like (P2a final review L4)", () => {
  it("an empty <f/>, <f></f> or <f aca=\"1\"/> is a formula cell, on the sheet it is on, with its cached value as its text", async () => {
    const plain = '<sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData>';
    const formulas = '<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>rate</t></is></c></row>'
      + '<row r="2"><c r="A2"><f t="dataTable" ref="A2:A3" dt2D="0" dtr="0" r1="B1"/><v>111</v></c></row>'
      + '<row r="3"><c r="A3"><f></f><v>222</v></c></row>'
      + '<row r="4"><c r="A4"><f t="shared" si="7"/><v>333</v></c></row>'
      + '<row r="5"><c r="A5"><f t="array" ref="A5">1+1</f><v>444</v></c></row>'
      + '<row r="6"><c r="A6"><f aca="1"/><v>555</v></c></row>'
      + '<row r="7"><c\nr="A7"><f/></c><c r="B7"><v>8</v></c></row></sheetData>';
    const g = grid(await readRateFile({ name: "formulas.xlsx", bytes: xmlPackage({ sheets: [plain, formulas] }) }));
    const [s1, s2] = [sheet(g, "S1"), sheet(g, "S2")];
    expect([cellAt(s1, 1, 1)!.type, cellAt(s2, 1, 1)!.type, cellAt(s2, 7, 2)!.type]).toEqual(["number", "string", "number"]);
    expect([2, 3, 4, 5, 6, 7].map((r) => [cellAt(s2, r, 1)?.type, cellAt(s2, r, 1)?.text])).toEqual([
      ["formula", "111"], ["formula", "222"], ["formula", "333"], ["formula", "444"], ["formula", "555"], ["formula", ""],
    ]);
  });
});
