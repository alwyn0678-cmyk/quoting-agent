import type { IssueCode } from "../codes.js";
import { normalizeHeader, type ColumnRole, type MappingSpec, type TableSpec } from "../mapping.js";
import { statesAmount } from "../parse/number.js";
import { address, cellRef, colLetters, colNumber, type GridSheet } from "../read/grid.js";
import type { Ctx } from "./context.js";

/**
 * A table's frame: its sheet, its header (header rows joined with " / " after merged cells are filled
 * across their range, research M1), the columns the mapping claims by header text or letter, and its
 * data rows (from the start row until the end row, the declared run of blank rows, or the sheet's end;
 * blank rows are not data). A column with a header — or with data — that nothing claims or ignores is
 * INGEST_UNMAPPED_COLUMN. A table whose sheet or headers are missing is fatal: every data row is then
 * REJECTED with that code, so the reconciliation still accounts for each one.
 */

export type MergedTariff = MappingSpec["tariff"] & NonNullable<TableSpec["tariff"]>;

export interface Locator {
  header?: readonly string[];
  col?: string;
}

export interface Fatal {
  code: IssueCode;
  message: string;
  ref: string;
}

export interface Frame {
  index: number;
  spec: TableSpec;
  sheet: GridSheet;
  tariff: MergedTariff;
  dataRows: number[];
  /** Set when the table cannot be read; every data row is rejected with it. */
  fatal: Fatal | null;
  /** Columns the mapping claims (declared roles, freight, charge columns). */
  claimed: ReadonlySet<number>;
  headerText(col: number): string;
  headerRef(col: number): string;
  /** The column a locator names; null (and the frame fatal) when it names none or several. */
  locate(locator: Locator, what: string): number | null;
  /** The column a declared role is in, or null when the table does not declare the role. */
  roleCol(role: ColumnRole): number | null;
}

export function buildFrame(ctx: Ctx, index: number, spec: TableSpec): Frame | { missingSheet: Fatal } {
  const sheet = ctx.sheet(spec.sheet);
  if (!sheet) {
    const message = `table ${index + 1}: the file has no sheet '${spec.sheet}'`;
    return { missingSheet: { code: "INGEST_MAPPING_MISMATCH", message, ref: cellRef(spec.sheet, "A1") } };
  }
  const tariff = { ...ctx.mapping.tariff, ...spec.tariff } as MergedTariff;
  const width = sheet.colCount;
  const headers: string[] = [""];
  const headerRefs: string[] = [""];
  for (let col = 1; col <= width; col++) {
    const parts: string[] = [];
    let ref = cellRef(sheet.name, address(spec.header_rows[0]!, col));
    for (const r of spec.header_rows) {
      const read = ctx.read(sheet, r, col);
      const text = read.ok ? read.cell.text.trim() : "";
      if (text !== "" && parts.length === 0) ref = cellRef(sheet.name, address(r, col));
      if (text !== "" && parts.at(-1) !== text) parts.push(text);
    }
    headers.push(parts.join(" / "));
    headerRefs.push(ref);
  }
  for (const r of spec.header_rows) ctx.accountRange(sheet.name, r, 1, r, width);

  const dataRows = findDataRows(sheet, spec);
  for (const r of dataRows) ctx.accountRange(sheet.name, r, 1, r, width);

  const claimed = new Set<number>();
  const frame: Frame = {
    index, spec, sheet, tariff, dataRows, fatal: null, claimed,
    headerText: (col) => headers[col] ?? "",
    headerRef: (col) => headerRefs[col] ?? cellRef(sheet.name, address(spec.header_rows[0]!, col)),
    locate(locator, what) {
      const col = findColumn(headers, locator);
      if (typeof col === "number") {
        claimed.add(col);
        return col;
      }
      const ref = cellRef(sheet.name, address(spec.header_rows[0]!, 1));
      frame.fatal ??= { code: "INGEST_MAPPING_MISMATCH", message: `table ${index + 1} (${what}): ${col.why}`, ref };
      return null;
    },
    roleCol(role) {
      const c = spec.columns[role];
      return c ? frame.locate(c, role) : null;
    },
  };
  // Claim every declared column now, so an unmapped one is found whatever the row loop reads.
  for (const role of Object.keys(spec.columns) as ColumnRole[]) frame.roleCol(role);
  return frame;
}

function findColumn(headers: readonly string[], locator: Locator): number | { why: string } {
  if (locator.col) {
    const n = colNumber(locator.col);
    return n ?? { why: `'${locator.col}' is not a column` };
  }
  const wanted = new Set((locator.header ?? []).map(normalizeHeader));
  const hits = headers.flatMap((h, col) => (col > 0 && wanted.has(normalizeHeader(h)) ? [col] : []));
  if (hits.length === 1) return hits[0]!;
  const names = (locator.header ?? []).map((h) => `'${h}'`).join(" or ");
  if (hits.length === 0) return { why: `no column is headed ${names}` };
  return { why: `${names} heads columns ${hits.map(colLetters).join(" and ")}` };
}

const rowHasContent = (sheet: GridSheet, row: number): boolean => {
  for (let col = 1; col <= sheet.colCount; col++) {
    const c = sheet.cells.get(address(row, col));
    if (c && c.type !== "merge" && (c.text.trim() !== "" || c.type === "formula")) return true;
  }
  return false;
};

function findDataRows(sheet: GridSheet, spec: TableSpec): number[] {
  const rows: number[] = [];
  // Rows past the sheet's used area are empty: an end row far beyond it reads no further.
  const last = Math.min(spec.data.end_row ?? sheet.rowCount, sheet.rowCount);
  let blanks = 0;
  for (let r = spec.data.start_row; r <= last; r++) {
    if (!rowHasContent(sheet, r)) {
      blanks += 1;
      if (spec.data.end_row === undefined && spec.data.stop && blanks >= spec.data.stop.blank_rows) break;
      continue;
    }
    blanks = 0;
    rows.push(r);
  }
  return rows;
}

/** The skip reason of a row a reviewer excluded. */
export const EXCLUDED_BY_REVIEWER = "excluded_by_reviewer";

/** Why a data row is skipped before it is parsed (a reviewer's exclusion, a declared skip rule or a hidden row), or null. */
export function skipReason(ctx: Ctx, frame: Frame, row: number): string | null {
  if (ctx.options.excludeRows?.some((x) => x.sheet === frame.sheet.name && x.row === row)) return EXCLUDED_BY_REVIEWER;
  for (const rule of frame.spec.skip_rows) {
    if ("row" in rule) {
      if (rule.row === row) return rule.reason;
      continue;
    }
    const col = colNumber(rule.col)!;
    const read = ctx.read(frame.sheet, row, col);
    if (!read.ok || !new RegExp(rule.regex, "u").test(read.cell.text)) continue;
    if (rule.reason === "note") {
      const ref = read.cell.ref;
      const note = read.cell.text.trim().slice(0, 120);
      if (statesAmount(read.cell.text)) {
        ctx.addOnce("INGEST_NOTE_WITH_AMOUNT", `note row ${row} states an amount and is not imported: '${note}'`, ref);
      }
      else ctx.addOnce("INGEST_NOTE_IGNORED", `note row ${row} is not imported: '${read.cell.text.trim().slice(0, 120)}'`, ref);
    }
    return rule.reason;
  }
  if (frame.sheet.hiddenRows.has(row)) {
    ctx.addOnce("INGEST_HIDDEN_ROW_IGNORED", `hidden row ${row} is not imported`, cellRef(frame.sheet.name, address(row, 1)));
    return "hidden";
  }
  return null;
}

/**
 * After the rows are read: ignored columns (a hidden one needs acknowledging) and every column that is
 * neither claimed nor ignored but has a header, or data in a row that was read, is unmapped.
 */
export function checkColumns(ctx: Ctx, frame: Frame, readRows: readonly number[]): void {
  const claimed = frame.claimed;
  const ignored = new Set<number>();
  for (const ig of frame.spec.ignore_columns) {
    const col = findColumn(Array.from({ length: frame.sheet.colCount + 1 }, (_, c) => frame.headerText(c)), ig);
    if (typeof col !== "number") continue; // nothing there to ignore
    ignored.add(col);
    if (frame.sheet.hiddenCols.has(col)) {
      const message = `hidden column ${colLetters(col)} '${frame.headerText(col)}' is ignored (${ig.reason})`;
      ctx.addOnce("INGEST_HIDDEN_COLUMN_IGNORED", message, frame.headerRef(col));
    }
  }
  for (let col = 1; col <= frame.sheet.colCount; col++) {
    if (claimed.has(col) || ignored.has(col)) continue;
    if (frame.headerText(col) !== "") {
      const message = `column ${colLetters(col)} '${frame.headerText(col)}' is neither mapped nor ignored with a reason`;
      ctx.addOnce("INGEST_UNMAPPED_COLUMN", message, frame.headerRef(col));
      continue;
    }
    const withData = readRows.find((r) => {
      const c = frame.sheet.cells.get(address(r, col));
      return c && c.type !== "merge" && c.text.trim() !== "";
    });
    if (withData !== undefined) {
      const ref = cellRef(frame.sheet.name, address(withData, col));
      ctx.addOnce("INGEST_UNMAPPED_COLUMN", `column ${colLetters(col)} has no header but holds data`, ref);
    }
  }
}
