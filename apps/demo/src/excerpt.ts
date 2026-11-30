import type { IngestWalkthrough, SheetCellKind, SheetGrid } from "./data/types.js";

/**
 * The walkthrough's sheet addressing, and the inline row excerpt: below 1100 px a cell reference opens a few
 * cells of the sheet in place instead of scrolling back to step 1. An excerpt is the sheet's own cells, as
 * sent (tested): the columns that name the row (carrier, from, to, equipment) and the cell referenced. The header
 * row and a merged row show the referenced cell alone; a hidden column, and any cell of a hidden sheet, shows only
 * when it is the cell referenced.
 */

/** "FCL ZADUR!D9" → "D9". */
export const local = (ref: string) => ref.slice(ref.indexOf("!") + 1);

/** "FCL ZADUR!D9" → "FCL ZADUR". */
export const sheetOf = (ref: string) => ref.slice(0, ref.indexOf("!"));

/** The sheet a reference points into; a reference to no sheet of the workbook gets none. */
export const gridOf = (w: IngestWalkthrough, ref: string): SheetGrid | null => w.sheets.find((s) => s.name === sheetOf(ref)) ?? null;

export function colLetter(n: number): string {
  let s = "";
  for (let k = n; k > 0; k = Math.floor((k - 1) / 26)) s = String.fromCharCode(65 + ((k - 1) % 26)) + s;
  return s;
}

export function parseCell(a: string): { row: number; col: number } {
  const m = /^([A-Z]+)(\d+)$/.exec(a);
  if (!m) return { row: 0, col: 0 };
  const col = [...m[1]!].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
  return { row: Number(m[2]), col };
}

export interface ExcerptCell {
  /** "I9". */
  ref: string;
  col: string;
  /** The header row's label for the column ("40HC"); "" when it has none. */
  head: string;
  v: string;
  k: SheetCellKind | "empty";
  target: boolean;
}

export interface Excerpt {
  sheet: string;
  row: number;
  cells: ExcerptCell[];
}

/** A whole row of a sheet (a reconciliation row, a lane's row). */
export interface RowRef {
  sheet: string;
  row: number;
}

export function rowExcerpt(w: IngestWalkthrough, ref: string | RowRef): Excerpt {
  const name = typeof ref === "string" ? sheetOf(ref) : ref.sheet;
  const target = typeof ref === "string" ? parseCell(local(ref)) : null;
  const row = target ? target.row : (ref as RowRef).row;
  const g = w.sheets.find((s) => s.name === name);
  if (!g) return { sheet: name, row, cells: [] };
  // The header row is the one above the first data row the importer reconciled on this sheet.
  const firstData = Math.min(...w.reconciliation.filter((t) => t.sheet === g.name).flatMap((t) => t.rows.map((r) => r.row)));
  const header = Number.isFinite(firstData) ? firstData - 1 : 0;
  const merged = g.merges.some((m) => {
    const [a = "", b = a] = m.split(":");
    const p = parseCell(a);
    const q = parseCell(b);
    return p.row <= row && row <= q.row;
  });
  // The naming columns come from the mapping; a sheet it reads no table from (a read-me, a hidden sheet) has none.
  const naming = g.key_cols.map((c) => parseCell(`${c}1`).col);
  const cols = row <= header || merged || naming.length === 0
    ? (target ? [target.col] : naming.slice(0, 1))
    : [...naming, ...(target && !naming.includes(target.col) ? [target.col] : [])].sort((a, b) => a - b);
  const cell = (r: number, c: number) => g.rows[r - 1]?.[c - 1] ?? null;
  return {
    sheet: g.name,
    row,
    cells: cols.map((c) => {
      const own = cell(row, c);
      return {
        ref: `${colLetter(c)}${row}`,
        col: colLetter(c),
        // A merged row is one cell across the sheet: no column heading applies to it.
        head: header > 0 && row > header && !merged ? (cell(header, c)?.v ?? "") : "",
        v: own?.v ?? "",
        k: own ? own.k : "empty",
        target: target !== null && target.col === c,
      };
    }),
  };
}
