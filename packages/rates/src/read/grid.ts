/**
 * The grid: a workbook as data, nothing more. Every reader (.xlsx, .csv) produces this shape and the
 * interpreter reads only this shape. A cell keeps its raw text exactly as stored — a number in its
 * plain decimal spelling, a date-typed cell as YYYY-MM-DD, a formula's CACHED result (the formula text
 * kept beside it, never evaluated) — and its type, so a parser knows whether locale rules apply (they
 * apply to text, never to a stored number). Merged ranges are recorded on every covered cell, so a
 * reader of row 2 sees the "20'" written once across A1:B1. Rows and columns are 1-based.
 */

export type CellType = "string" | "number" | "date" | "boolean" | "formula" | "error" | "merge";

export interface GridCell {
  /** A1-style address within its sheet. */
  address: string;
  row: number;
  col: number;
  /** Raw text as stored; a formula cell's cached result ("" when it has none); "" on a merged-over cell. */
  text: string;
  type: CellType;
  /** Formula cells only: the formula text (never evaluated) and the type of its cached result. */
  formula?: string;
  resultType?: Exclude<CellType, "formula" | "merge">;
  /** Set on every cell of a merged range except its origin: the address holding the range's value. */
  mergeOrigin?: string;
}

export interface GridSheet {
  name: string;
  /** Hidden or very hidden in the workbook. */
  hidden: boolean;
  /** Last row and column holding a cell. */
  rowCount: number;
  colCount: number;
  hiddenRows: ReadonlySet<number>;
  hiddenCols: ReadonlySet<number>;
  /** Merged ranges as written ("A1:B1"). */
  merges: readonly string[];
  /** Cells by address; absent = empty. */
  cells: ReadonlyMap<string, GridCell>;
}

export interface Grid {
  file: { name: string; kind: "xlsx" | "csv"; sha256: string; bytes: number };
  sheets: readonly GridSheet[];
}

/** Column number → letters (1 → A, 27 → AA). */
export function colLetters(col: number): string {
  let s = "";
  for (let n = col; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** Column letters → number (A → 1, AA → 27); null when not letters. */
export function colNumber(letters: string): number | null {
  if (!/^[A-Z]{1,3}$/.test(letters)) return null;
  return [...letters].reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0);
}

export const address = (row: number, col: number): string => `${colLetters(col)}${row}`;

/** "B7" → { row: 7, col: 2 }; null when not an A1 address. */
export function parseAddress(a: string): { row: number; col: number } | null {
  const m = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(a);
  const col = m ? colNumber(m[1]!) : null;
  return m && col ? { row: Number(m[2]), col } : null;
}

/** "A1:C4" → its corners; a single address is a one-cell range. */
export function parseRange(r: string): { top: number; left: number; bottom: number; right: number } | null {
  const [a, b = a] = r.split(":");
  const p = parseAddress(a ?? "");
  const q = parseAddress(b ?? "");
  if (!p || !q) return null;
  return { top: Math.min(p.row, q.row), left: Math.min(p.col, q.col), bottom: Math.max(p.row, q.row), right: Math.max(p.col, q.col) };
}

/** A cell's reference as issues and receipts cite it: "Sheet!B7". */
export const cellRef = (sheet: string, addr: string): string => `${sheet}!${addr}`;

export const cellAt = (sheet: GridSheet, row: number, col: number): GridCell | undefined => sheet.cells.get(address(row, col));

/** The cell whose value shows at (row, col): the origin of a merged range, else the cell itself. */
export function valueCell(sheet: GridSheet, row: number, col: number): GridCell | undefined {
  const c = cellAt(sheet, row, col);
  return c?.mergeOrigin ? sheet.cells.get(c.mergeOrigin) : c;
}

/** The text that shows at (row, col), trimmed; "" for an empty cell. */
export const textAt = (sheet: GridSheet, row: number, col: number): string => valueCell(sheet, row, col)?.text.trim() ?? "";

export const sheetByName = (grid: Grid, name: string): GridSheet | undefined => grid.sheets.find((s) => s.name === name);
