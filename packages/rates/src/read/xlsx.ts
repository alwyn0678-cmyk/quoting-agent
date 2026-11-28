import ExcelJS from "exceljs";
import { issue, type Issue } from "../codes.js";
import { READ_LIMITS } from "./checks.js";
import { address, parseAddress, parseRange, type CellType, type GridCell, type GridSheet } from "./grid.js";
import { packStored, type FormulaCells, type PackagePart } from "./package.js";

/**
 * .xlsx → grid sheets via exceljs (already the repo's workbook library). exceljs reads a stored copy of
 * the parts `openPackage` inflated within its caps — it never inflates anything itself — and evaluates
 * nothing: a formula arrives as its text plus the result Excel cached, and both are kept as data — and a cell
 * whose `<f>` element exceljs reads as a plain value (`<f/>`, `<f aca="1"/>`: `openPackage` notes them) is a
 * formula cell too, its formula text empty. Data
 * validations are not loaded (the grid never reads them, and exceljs expands their ranges cell by cell).
 * Sheet, row and column limits are counted by content — the last row and column holding a value, so a
 * formatted empty row 6000 is no row — on each grid sheet, before the interpreter reads any row.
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

function readCell(c: ExcelJS.Cell, row: number, col: number, formulas: ReadonlySet<string>): GridCell {
  const at = { address: address(row, col), row, col };
  if (c.type === ExcelJS.ValueType.Formula) {
    const v = c.value as ExcelJS.CellFormulaValue | ExcelJS.CellSharedFormulaValue;
    const result = plain(v.result);
    const formula = c.formula ?? ("formula" in v ? v.formula : "") ?? "";
    return { ...at, type: "formula", formula, text: result.text, resultType: result.type };
  }
  const value = plain(c.value);
  return formulas.has(at.address) ? { ...at, type: "formula", formula: "", text: value.text, resultType: value.type } : { ...at, ...value };
}

function readSheet(ws: ExcelJS.Worksheet, formulas: ReadonlySet<string>): GridSheet {
  const cells = new Map<string, GridCell>();
  const hiddenRows = new Set<number>();
  // Rows with a value only: a formatted empty row is not one (and is never materialised).
  ws.eachRow((row, r) => {
    if (row.hidden) hiddenRows.add(r);
    row.eachCell({ includeEmpty: false }, (c, col) => {
      if (c.type === ExcelJS.ValueType.Merge) return; // set from the merge list below
      const cell = readCell(c, r, col, formulas);
      if (cell.text !== "" || cell.type === "formula") cells.set(cell.address, cell);
    });
  });
  // An empty formula element with no cached value: exceljs keeps no cell at all.
  for (const a of formulas) {
    const at = parseAddress(a);
    if (at && !cells.has(a)) cells.set(a, { address: a, row: at.row, col: at.col, type: "formula", formula: "", text: "", resultType: "string" });
  }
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
  let rowCount = 0;
  let colCount = 0;
  for (const c of cells.values()) {
    rowCount = Math.max(rowCount, c.row);
    colCount = Math.max(colCount, c.col);
  }
  const hiddenCols = new Set<number>();
  for (let col = 1; col <= Math.min(colCount, READ_LIMITS.maxColsPerSheet); col++) if (ws.getColumn(col).hidden) hiddenCols.add(col);
  return { name: ws.name, hidden: ws.state !== "visible", rowCount, colCount, hiddenRows, hiddenCols, merges, cells };
}

export async function readXlsx(parts: readonly PackagePart[], formulaCells: FormulaCells): Promise<{ sheets: GridSheet[] } | { issues: Issue[] }> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(packStored(parts) as unknown as ExcelJS.Buffer, { ignoreNodes: ["dataValidations"] });
  } catch (e) {
    const why = e instanceof Error ? e.message.slice(0, 120) : "unknown error";
    return { issues: [issue("INGEST_FILE_UNREADABLE", `the workbook could not be decoded (${why})`)] };
  }
  if (wb.worksheets.length > READ_LIMITS.maxSheets) {
    return { issues: [issue("INGEST_TOO_LARGE", `${wb.worksheets.length} sheets (at most ${READ_LIMITS.maxSheets})`)] };
  }
  const sheets = wb.worksheets.map((ws) => readSheet(ws, formulaCells.get(ws.id) ?? new Set()));
  const sizes: Issue[] = [];
  for (const s of sheets) {
    const { maxRowsPerSheet: rows, maxColsPerSheet: cols } = READ_LIMITS;
    if (s.rowCount > rows) sizes.push(issue("INGEST_TOO_LARGE", `sheet '${s.name}' has ${s.rowCount} rows (at most ${rows})`));
    if (s.colCount > cols) sizes.push(issue("INGEST_TOO_LARGE", `sheet '${s.name}' has ${s.colCount} columns (at most ${cols})`));
  }
  return sizes.length > 0 ? { issues: sizes } : { sheets };
}
