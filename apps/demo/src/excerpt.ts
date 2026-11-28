import type { IngestWalkthrough, SheetCellKind } from "./data/types.js";

/**
 * The walkthrough's sheet addressing, and the inline row excerpt: below 1100 px a cell reference opens a few
 * cells of the sheet in place instead of scrolling back to step 1. An excerpt is the sheet's own cells, as
 * sent (tested): the columns that name the row (carrier, from, to) and the cell referenced. The header row and
 * a merged row show the referenced cell alone; a hidden column shows only when it is the cell referenced.
 */

/** "FCL Q1!I9" → "I9" (a walkthrough shows one sheet). */
export const local = (ref: string) => ref.slice(ref.indexOf("!") + 1);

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

/** The columns that name a data row: carrier, port of loading, port of discharge (G03's layout). */
const NAMING = 3;

export function rowExcerpt(w: IngestWalkthrough, ref: string | number): Excerpt {
  const g = w.sheet;
  const target = typeof ref === "string" ? parseCell(local(ref)) : null;
  const row = target ? target.row : (ref as number);
  // The header row is the one above the first data row the importer reconciled.
  const firstData = Math.min(...w.reconciliation.flatMap((t) => t.rows.map((r) => r.row)));
  const header = Number.isFinite(firstData) ? firstData - 1 : 0;
  const merged = g.merges.some((m) => {
    const [a = "", b = a] = m.split(":");
    const p = parseCell(a);
    const q = parseCell(b);
    return p.row <= row && row <= q.row;
  });
  const cols = row <= header || merged ? (target ? [target.col] : [1]) : [...Array.from({ length: NAMING }, (_, i) => i + 1), ...(target && target.col > NAMING ? [target.col] : [])];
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
