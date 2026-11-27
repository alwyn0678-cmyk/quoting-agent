import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { readRateFile, READ_LIMITS, type ReadResult } from "./index.js";
import { cellAt, textAt, type Grid } from "./grid.js";
import { csvBytes, xlsxBytes, zipBytes } from "../testing/workbook.js";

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
  it(`a file over ${READ_LIMITS.maxFileBytes / 1024 / 1024} MB, or a package that unzips past ${READ_LIMITS.maxUnzippedBytes / 1024 / 1024} MB, is too big`, async () => {
    const big = new Uint8Array(READ_LIMITS.maxFileBytes + 1);
    expect(codes(await readRateFile({ name: "big.csv", bytes: big }, { csv: { delimiter: ",", encoding: "utf-8" } }))).toContain("INGEST_FILE_TOO_BIG");
    const bomb = zipBytes([{ name: "[Content_Types].xml" }, { name: "xl/workbook.xml" }, { name: "xl/worksheets/sheet1.xml", declaredSize: READ_LIMITS.maxUnzippedBytes + 1 }]);
    expect(codes(await readRateFile({ name: "bomb.xlsx", bytes: bomb }))).toEqual(["INGEST_FILE_TOO_BIG"]);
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
