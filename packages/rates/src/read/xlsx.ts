import ExcelJS from "exceljs";
import { issue, type Issue } from "../codes.js";
import { READ_LIMITS } from "./checks.js";
import { address, parseRange, type CellType, type GridCell, type GridSheet } from "./grid.js";

/**
 * .xlsx → grid sheets via exceljs (already the repo's workbook library). exceljs decodes the package
 * but evaluates nothing: a formula arrives as its text plus the result Excel cached, and both are
 * kept as data. Sheet, row and column limits are checked on the decoded workbook before any row is
 * copied into the grid; the file checks (checks.ts) bounded the decoded size before this ran.
 */

type Plain = Exclude<CellType, "formula" | "merge">;

/** A value as raw text and its type. Dates as YYYY-MM-DD (exceljs reads Excel dates as UTC). */
function plain(v: unknown): { text: string; type: Plain } {
  if (v === null || v === undefined) return { text: "", type: "string" };
  if (typeof v === "number") return { text: String(v), type: "number" };
  if (typeof v === "boolean") return { text: String(v), type: "boolean" };
  if (typeof v === "string") return { text: v, type: "string" };
  if (v instanceof Date) return { text: Number.isNaN(v.getTime()) ? "" : v.toISOString().slice(0, 10), type: "date" };
  if (typeof v === "object") {
    const o = v as { richText?: { text: string }[]; text?: unknown; error?: string };
    if (Array.isArray(o.richText)) return { text: o.richText.map((r) => r.text).join(""), type: "string" };
    if (typeof o.error === "string") return { text: o.error, type: "error" };
    if (typeof o.text === "string") return { text: o.text, type: "string" }; // hyperlink: its shown text only
  }
  return { text: "", type: "error" };
}

function readCell(c: ExcelJS.Cell, row: number, col: number): GridCell {
  const at = { address: address(row, col), row, col };
  if (c.type === ExcelJS.ValueType.Formula) {
    const v = c.value as ExcelJS.CellFormulaValue | ExcelJS.CellSharedFormulaValue;
    const result = plain(v.result);
    return { ...at, type: "formula", formula: c.formula ?? ("formula" in v ? v.formula : "") ?? "", text: result.text, resultType: result.type };
  }
  return { ...at, ...plain(c.value) };
}

function readSheet(ws: ExcelJS.Worksheet): GridSheet {
  const cells = new Map<string, GridCell>();
  const hiddenRows = new Set<number>();
  ws.eachRow({ includeEmpty: true }, (row, r) => {
    if (row.hidden) hiddenRows.add(r);
    row.eachCell({ includeEmpty: false }, (c, col) => {
      if (c.type === ExcelJS.ValueType.Merge) return; // set from the merge list below
      const cell = readCell(c, r, col);
      if (cell.text !== "" || cell.type === "formula") cells.set(cell.address, cell);
    });
  });
  const merges = ((ws.model as { merges?: string[] }).merges ?? []).filter((m) => parseRange(m) !== null);
  for (const m of merges) {
    const r = parseRange(m)!;
    const origin = address(r.top, r.left);
    for (let row = r.top; row <= r.bottom; row++) {
      for (let col = r.left; col <= r.right; col++) {
        const a = address(row, col);
        if (a !== origin) cells.set(a, { address: a, row, col, text: "", type: "merge", mergeOrigin: origin });
      }
    }
  }
  const hiddenCols = new Set<number>();
  for (let col = 1; col <= ws.columnCount; col++) if (ws.getColumn(col).hidden) hiddenCols.add(col);
  let rowCount = 0;
  let colCount = 0;
  for (const c of cells.values()) {
    rowCount = Math.max(rowCount, c.row);
    colCount = Math.max(colCount, c.col);
  }
  return { name: ws.name, hidden: ws.state !== "visible", rowCount, colCount, hiddenRows, hiddenCols, merges, cells };
}

export async function readXlsx(bytes: Uint8Array): Promise<{ sheets: GridSheet[] } | { issues: Issue[] }> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) as unknown as ExcelJS.Buffer);
  } catch (e) {
    return { issues: [issue("INGEST_FILE_UNREADABLE", `the workbook could not be decoded (${e instanceof Error ? e.message.slice(0, 120) : "unknown error"})`)] };
  }
  const sizes: Issue[] = [];
  if (wb.worksheets.length > READ_LIMITS.maxSheets) sizes.push(issue("INGEST_TOO_LARGE", `${wb.worksheets.length} sheets (at most ${READ_LIMITS.maxSheets})`));
  for (const ws of wb.worksheets) {
    if (ws.rowCount > READ_LIMITS.maxRowsPerSheet) sizes.push(issue("INGEST_TOO_LARGE", `sheet '${ws.name}' has ${ws.rowCount} rows (at most ${READ_LIMITS.maxRowsPerSheet})`));
    if (ws.columnCount > READ_LIMITS.maxColsPerSheet) sizes.push(issue("INGEST_TOO_LARGE", `sheet '${ws.name}' has ${ws.columnCount} columns (at most ${READ_LIMITS.maxColsPerSheet})`));
  }
  if (sizes.length > 0) return { issues: sizes };
  return { sheets: wb.worksheets.map(readSheet) };
}
