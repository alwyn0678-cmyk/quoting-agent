import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { readRateFile, READ_LIMITS, type ReadResult } from "./index.js";
import { cellAt, textAt, type Grid } from "./grid.js";
import { WORKSHEET_OPEN, csvBytes, deflateWithFill, xlsxBytes, xmlPackage, zipBytes } from "../testing/workbook.js";

/** P2a A1: files become a grid — sheets, hidden flags, merges, raw text and types — after the file
 *  checks, and nothing in a file is ever executed. */

const grid = (r: ReadResult): Grid => {
  if (!r.ok) throw new Error(r.issues.map((i) => `${i.code}: ${i.message}`).join("; "));
  return r.grid;
};
const codes = (r: ReadResult): string[] => (r.ok ? [] : r.issues.map((i) => i.code));
const sheet = (g: Grid, name: string) => g.sheets.find((s) => s.name === name)!;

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
      { name: "FCL", rows: [["POL", "POD", "Int. Kosten"], ["Hamburg", "Shanghai", 120], ["old", "row", 1]], hiddenCols: ["C"], hiddenRows: [3] },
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
      ["number", "46388"], ["date", "2027-01-31"], ["number", "30.57"], ["boolean", "true"], ["string", "USD 10,000"], ["string", " Ningbo* "],
    ]);
    expect([s.rowCount, s.colCount]).toEqual([1, 6]);
  });

  it("the grid carries the file's name, kind, size and sha256", async () => {
    const bytes = await xlsxBytes([{ name: "S", rows: [["a"]] }]);
    const g = grid(await readRateFile({ name: "rates.xlsx", bytes }));
    expect(g.file).toEqual({ name: "rates.xlsx", kind: "xlsx", bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
  });
});

describe(".csv reads with a declared delimiter and encoding", () => {
  it("a Windows-1252 semicolon CSV with decimal commas: umlauts decode and numbers stay raw text", async () => {
    const text = "Von PLZ;Nach PLZ;Preis je LKW;Gültig bis;Bemerkung\r\n20;80;1.234,50;31.12.2026;\r\n21;81;0,55;31.12.2026;auf Anfrage\r\n";
    const g = grid(await readRateFile({ name: "heidewind-ftl.csv", bytes: csvBytes(text, "windows-1252") }, { csv: { delimiter: ";", encoding: "windows-1252" } }));
    expect(g.file.kind).toBe("csv");
    const s = g.sheets[0]!;
    expect([s.name, s.hidden, s.rowCount, s.colCount]).toEqual(["csv", false, 3, 5]);
    expect([textAt(s, 1, 4), textAt(s, 2, 3), textAt(s, 3, 3), textAt(s, 3, 5)]).toEqual(["Gültig bis", "1.234,50", "0,55", "auf Anfrage"]);
    expect(cellAt(s, 2, 3)!.type).toBe("string");
    expect(cellAt(s, 2, 5)).toBeUndefined();
  });

  it("quoted fields hold the delimiter, line breaks and doubled quotes; a UTF-8 BOM is dropped", async () => {
    const text = "﻿Orig,Dest,Remark\n\"SIN\",FRA,\"via DXB, \"\"daily\"\"\nsecond line\"\n";
    const s = grid(await readRateFile({ name: "air.csv", bytes: csvBytes(text) }, { csv: { delimiter: ",", encoding: "utf-8" } })).sheets[0]!;
    expect([textAt(s, 1, 1), textAt(s, 2, 1), textAt(s, 2, 3)]).toEqual(["Orig", "SIN", "via DXB, \"daily\"\nsecond line"]);
  });

  it("bytes that are not valid in the declared encoding, an unterminated quote, or no declared dialect are unreadable", async () => {
    const bad = new Uint8Array([0x4f, 0x72, 0x69, 0x67, 0x0a, 0xc3, 0x28]);
    expect(codes(await readRateFile({ name: "x.csv", bytes: bad }, { csv: { delimiter: ",", encoding: "utf-8" } }))).toEqual(["INGEST_FILE_UNREADABLE"]);
    expect(codes(await readRateFile({ name: "x.csv", bytes: csvBytes("a,\"b\n") }, { csv: { delimiter: ",", encoding: "utf-8" } }))).toEqual(["INGEST_FILE_UNREADABLE"]);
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
    expect(codes(await readRateFile({ name: "rates.xlsx", bytes: zipBytes([{ name: "word/document.xml" }]) }))).toEqual(["INGEST_FILE_SIGNATURE"]);
    const dialect = { csv: { delimiter: ",", encoding: "utf-8" } } as const;
    expect(codes(await readRateFile({ name: "rates.csv", bytes: await xlsxBytes([{ name: "S" }]) }, dialect))).toEqual(["INGEST_FILE_SIGNATURE"]);
    expect(codes(await readRateFile({ name: "rates.csv", bytes: new Uint8Array([0x61, 0x00, 0x62]) }, dialect))).toEqual(["INGEST_FILE_SIGNATURE"]);
  });
  it(`a file over ${READ_LIMITS.maxFileBytes / 1024 / 1024} MB is too big; a package declaring more than ${READ_LIMITS.maxUnzippedBytes / 1024 / 1024} MB unzipped is too large`, async () => {
    const big = new Uint8Array(READ_LIMITS.maxFileBytes + 1);
    expect(codes(await readRateFile({ name: "big.csv", bytes: big }, { csv: { delimiter: ",", encoding: "utf-8" } }))).toContain("INGEST_FILE_TOO_BIG");
    const sheet = { name: "xl/worksheets/sheet1.xml", declaredSize: READ_LIMITS.maxUnzippedBytes + 1 };
    const bomb = zipBytes([{ name: "[Content_Types].xml" }, { name: "xl/workbook.xml" }, sheet]);
    expect(codes(await readRateFile({ name: "bomb.xlsx", bytes: bomb }))).toEqual(["INGEST_TOO_LARGE"]);
  });
  it(`more than ${READ_LIMITS.maxRowsPerSheet} rows or ${READ_LIMITS.maxColsPerSheet} columns on a sheet is too large; no grid is returned`, async () => {
    const rows = Array.from({ length: READ_LIMITS.maxRowsPerSheet + 1 }, (_, i) => [`r${i}`]);
    const tall = await readRateFile({ name: "g12.xlsx", bytes: await xlsxBytes([{ name: "Rates", rows: [["ok"]] }, { name: "Second", rows }]) });
    expect(tall.ok).toBe(false);
    expect(codes(tall)).toEqual(["INGEST_TOO_LARGE"]);
    const wide = await readRateFile({ name: "wide.xlsx", bytes: await xlsxBytes([{ name: "W", rows: [Array.from({ length: READ_LIMITS.maxColsPerSheet + 1 }, () => "x")] }]) });
    expect(codes(wide)).toEqual(["INGEST_TOO_LARGE"]);
    const csv = rows.map((r) => r[0]).join("\n");
    expect(codes(await readRateFile({ name: "tall.csv", bytes: csvBytes(csv) }, { csv: { delimiter: ",", encoding: "utf-8" } }))).toEqual(["INGEST_TOO_LARGE"]);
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

  it(`each part is capped at ${READ_LIMITS.maxPartBytes / MB} MB and the parts together at ${READ_LIMITS.maxUnzippedBytes / MB} MB, inflated`, async () => {
    const part = (n: number) => ({ name: `xl/media/fill${n}.bin`, data: deflateWithFill("", 20 * MB, ""), deflated: true, declaredSize: 10 });
    expect(codes(await read(xmlPackage({ parts: [part(1), part(2)] })))).toEqual([]);
    const three = await read(xmlPackage({ parts: [part(1), part(2), part(3)] }));
    expect([...codes(three), three.ok ? "" : three.issues[0]!.message]).toEqual(["INGEST_TOO_LARGE", expect.stringMatching(/inflate past 52428800 bytes in total/)]);
  });

  it("rows and columns are counted by content: a formatted empty row 6000 or a styled empty cell in column XFD is no row or column", async () => {
    const sheet = `<sheetData><row r="1"><c r="A1"><v>1</v></c><c r="XFD1" s="0"/></row><row r="6000" ht="20" customHeight="1"/></sheetData>`;
    const s = grid(await read(xmlPackage({ sheet }))).sheets[0]!;
    expect([s.rowCount, s.colCount, [...s.cells.keys()]]).toEqual([1, 1, ["A1"]]);
    const tall = `<sheetData><row r="1"><c r="A1"><v>1</v></c></row><row r="5001"><c r="A5001"><v>2</v></c></row></sheetData>`;
    expect(codes(await read(xmlPackage({ sheet: tall })))).toEqual(["INGEST_TOO_LARGE"]);
  });

  it("a VBA project is found by its content type or relationship type, whatever the part is called (entities decoded)", async () => {
    const part = { name: "xl/project.dat", data: "VBA-ish bytes" };
    const byType = xmlPackage({ parts: [part], contentTypes: `<Override PartName="/xl/project.dat" ContentType="application/vnd.ms-office.vbaProject"/>` });
    const escaped = xmlPackage({ parts: [part], contentTypes: `<Default Extension="dat" ContentType="application/vnd.ms-office.vba&#80;roject"/>` });
    const byRel = xmlPackage({ parts: [part], rels: `<Relationship Id="rId9" Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="project.dat"/>` });
    for (const bytes of [byType, escaped, byRel]) expect(codes(await read(bytes))).toEqual(["INGEST_FILE_TYPE"]);
  });

  it("ranges exceljs would expand cell by cell are bounded before it runs: a merge, a column definition, a defined name", async () => {
    const merge = (ref: string) => `<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData><mergeCells count="1"><mergeCell ref="${ref}"/></mergeCells>`;
    expect(codes(await read(xmlPackage({ sheet: merge("A1:B2") })))).toEqual([]);
    for (const ref of ["A1:IV5000", "A1:XFD1048576", "A1:&#88;FD1048576"]) expect(codes(await read(xmlPackage({ sheet: merge(ref) })))).toEqual(["INGEST_TOO_LARGE"]);
    const cols = `<cols><col min="1" max="2000000000" width="9"/></cols><sheetData/>`;
    expect(codes(await read(xmlPackage({ sheet: cols })))).toEqual(["INGEST_TOO_LARGE"]);
    const names = `<definedNames><definedName name="all">S!$A$1:$XFD$1048576</definedName></definedNames>`;
    expect(codes(await read(xmlPackage({ workbook: names })))).toEqual(["INGEST_TOO_LARGE"]);
  });

  it("data validations, which the grid never reads, are not loaded: one over the whole sheet costs nothing", async () => {
    const dv = `<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>`
      + `<dataValidations count="1"><dataValidation type="whole" sqref="A1:XFD1048576"><formula1>1</formula1></dataValidation></dataValidations>`;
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
