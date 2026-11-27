import ExcelJS from "exceljs";

/**
 * Test and fixture support: build small .xlsx workbooks in memory with exceljs, the way forwarders'
 * sheets are laid out — title rows, merged headers, hidden columns and sheets, formula cells, Excel
 * date serials. Used by the rates tests and, later, by the golden-set generator (G01–G11), so a sheet
 * is described as data and rendered the same way everywhere. Never imported by runtime code.
 */

export type CellSpec =
  | string
  | number
  | boolean
  | null
  | { formula: string; result?: string | number }
  /** A date-typed cell (Excel stores a serial with a date format; exceljs reads it back as a date). */
  | { date: string };

export interface SheetSpec {
  name: string;
  hidden?: boolean | "veryHidden";
  /** Rows from row 1; null or a missing entry is an empty cell. */
  rows?: readonly (readonly CellSpec[])[];
  /** Cells by address, written after `rows`. */
  cells?: Readonly<Record<string, CellSpec>>;
  merges?: readonly string[];
  hiddenCols?: readonly string[];
  hiddenRows?: readonly number[];
}

function cellValue(v: CellSpec): ExcelJS.CellValue {
  if (v === null || typeof v !== "object") return v;
  if ("date" in v) return new Date(`${v.date}T00:00:00Z`);
  return v.result === undefined ? ({ formula: v.formula } as ExcelJS.CellFormulaValue) : ({ formula: v.formula, result: v.result } as ExcelJS.CellFormulaValue);
}

export async function xlsxBytes(sheets: readonly SheetSpec[]): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  for (const s of sheets) {
    const state = s.hidden === "veryHidden" ? "veryHidden" : s.hidden ? "hidden" : "visible";
    const ws = wb.addWorksheet(s.name, { state });
    (s.rows ?? []).forEach((row, i) => {
      row.forEach((v, j) => {
        if (v !== null && v !== undefined) ws.getCell(i + 1, j + 1).value = cellValue(v);
      });
    });
    for (const [addr, v] of Object.entries(s.cells ?? {})) ws.getCell(addr).value = cellValue(v);
    for (const m of s.merges ?? []) ws.mergeCells(m);
    for (const c of s.hiddenCols ?? []) ws.getColumn(c).hidden = true;
    for (const r of s.hiddenRows ?? []) ws.getRow(r).hidden = true;
  }
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

/** Excel's serial day number of a calendar date (1900 date system, as Excel writes it). */
export function excelSerial(iso: string): number {
  return Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000) + 25_569;
}

/**
 * A bare ZIP package (stored entries, CRC left 0) whose central directory declares the given names and
 * uncompressed sizes — for the file checks, which read only the directory and refuse the file before
 * anything opens it. `declaredSize` lets a test claim a size the bytes do not have (a zip bomb).
 */
export function zipBytes(entries: readonly { name: string; data?: string; declaredSize?: number }[]): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc.encode(e.name);
    const data = enc.encode(e.data ?? "");
    const size = e.declaredSize ?? data.length;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, size, true);
    local.setUint16(26, name.length, true);
    const localBytes = new Uint8Array([...new Uint8Array(local.buffer), ...name, ...data]);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    central.setUint16(6, 20, true);
    central.setUint32(20, data.length, true);
    central.setUint32(24, size, true);
    central.setUint16(28, name.length, true);
    central.setUint32(42, offset, true);
    centrals.push(new Uint8Array([...new Uint8Array(central.buffer), ...name]));
    locals.push(localBytes);
    offset += localBytes.length;
  }
  const cdSize = centrals.reduce((n, c) => n + c.length, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, entries.length, true);
  eocd.setUint16(10, entries.length, true);
  eocd.setUint32(12, cdSize, true);
  eocd.setUint32(16, offset, true);
  return new Uint8Array([...locals.flatMap((b) => [...b]), ...centrals.flatMap((b) => [...b]), ...new Uint8Array(eocd.buffer)]);
}

/** CSV text as bytes in the given encoding (only the characters Windows-1252 has, for that one). */
export function csvBytes(text: string, encoding: "utf-8" | "windows-1252" = "utf-8"): Uint8Array {
  if (encoding === "utf-8") return new TextEncoder().encode(text);
  const table = new Map<string, number>();
  const decoder = new TextDecoder("windows-1252");
  for (let b = 0; b < 256; b++) table.set(decoder.decode(new Uint8Array([b])), b);
  return new Uint8Array([...text].map((ch) => {
    const b = table.get(ch);
    if (b === undefined) throw new Error(`'${ch}' is not in Windows-1252`);
    return b;
  }));
}
