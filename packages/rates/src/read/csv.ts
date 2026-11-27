import { issue, type Issue } from "../codes.js";
import { READ_LIMITS } from "./checks.js";
import { address, type GridCell, type GridSheet } from "./grid.js";

/**
 * .csv → one grid sheet. The dialect is declared (by the mapping), never sniffed: the delimiter and the
 * encoding — UTF-8 (a BOM is dropped; invalid bytes are refused, not replaced) or Windows-1252, the
 * encoding of German and other European TMS exports. Fields follow RFC 4180: a quoted field may hold
 * the delimiter, line breaks and doubled quotes. Every cell is text: a CSV has no types, so numbers stay
 * as written ("1.234,50") for the declared locale to read. The row limit is checked on the decoded text
 * before any field is split.
 */

export interface CsvDialect {
  delimiter: string;
  encoding: "utf-8" | "windows-1252";
}

/** The sheet name a CSV's cells are cited under ("csv!B7"). */
export const CSV_SHEET = "csv";

function decode(bytes: Uint8Array, encoding: CsvDialect["encoding"]): string | null {
  try {
    const text = new TextDecoder(encoding, { fatal: encoding === "utf-8" }).decode(bytes);
    return text.startsWith("﻿") ? text.slice(1) : text;
  } catch {
    return null;
  }
}

/** Fields per record; null when a quote is never closed. */
function records(text: string, delimiter: string): string[][] | null {
  const out: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === "\"" && text[i + 1] === "\"") {
        field += "\"";
        i += 2;
      } else if (ch === "\"") {
        quoted = false;
        i += 1;
      } else {
        field += ch;
        i += 1;
      }
    } else if (ch === "\"" && field === "") {
      quoted = true;
      i += 1;
    } else if (text.startsWith(delimiter, i)) {
      row.push(field);
      field = "";
      i += delimiter.length;
    } else if (ch === "\r" || ch === "\n") {
      row.push(field);
      out.push(row);
      row = [];
      field = "";
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
    } else {
      field += ch;
      i += 1;
    }
  }
  if (quoted) return null;
  if (field !== "" || row.length > 0) {
    row.push(field);
    out.push(row);
  }
  return out;
}

export function readCsv(bytes: Uint8Array, dialect: CsvDialect): { sheets: GridSheet[] } | { issues: Issue[] } {
  const text = decode(bytes, dialect.encoding);
  if (text === null) return { issues: [issue("INGEST_FILE_UNREADABLE", `the file is not valid ${dialect.encoding} text`)] };
  // Every record ends at a line break, so the break count bounds the rows (a quoted break overcounts).
  const breaks = (text.match(/\r\n|\r|\n/g) ?? []).length + (/[\r\n]$/.test(text) ? 0 : 1);
  if (breaks > READ_LIMITS.maxRowsPerSheet) return { issues: [issue("INGEST_TOO_LARGE", `${breaks} lines (at most ${READ_LIMITS.maxRowsPerSheet} rows)`)] };
  const rows = records(text, dialect.delimiter);
  if (rows === null) return { issues: [issue("INGEST_FILE_UNREADABLE", "a quoted field is never closed")] };
  const widest = Math.max(0, ...rows.map((r) => r.length));
  if (widest > READ_LIMITS.maxColsPerSheet) return { issues: [issue("INGEST_TOO_LARGE", `${widest} columns (at most ${READ_LIMITS.maxColsPerSheet})`)] };
  const cells = new Map<string, GridCell>();
  let rowCount = 0;
  let colCount = 0;
  rows.forEach((fields, i) => {
    fields.forEach((text, j) => {
      if (text === "") return;
      const cell: GridCell = { address: address(i + 1, j + 1), row: i + 1, col: j + 1, text, type: "string" };
      cells.set(cell.address, cell);
      rowCount = Math.max(rowCount, i + 1);
      colCount = Math.max(colCount, j + 1);
    });
  });
  return { sheets: [{ name: CSV_SHEET, hidden: false, rowCount, colCount, hiddenRows: new Set(), hiddenCols: new Set(), merges: [], cells }] };
}
