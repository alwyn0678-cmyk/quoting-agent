import zlib from "node:zlib";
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
  return v.result === undefined
    ? ({ formula: v.formula } as ExcelJS.CellFormulaValue)
    : ({ formula: v.formula, result: v.result } as ExcelJS.CellFormulaValue);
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

/** An entry of a hand-built ZIP: stored text or bytes, or (`deflated`) raw-deflate bytes the reader must inflate. */
export interface ZipEntrySpec {
  name: string;
  data?: string | Uint8Array;
  deflated?: boolean;
  /** The uncompressed size the headers claim; default the data's own length. A lie makes a zip bomb. */
  declaredSize?: number;
}

/**
 * A bare ZIP package (CRC left 0) whose headers declare the given names and uncompressed sizes — for the
 * package checks, which walk the directory and inflate each entry themselves before any library opens it.
 * `declaredSize` lets a test claim a size the bytes do not have; `deflated` entries hold raw deflate.
 */
export function zipBytes(entries: readonly ZipEntrySpec[]): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc.encode(e.name);
    const data = typeof e.data === "string" || e.data === undefined ? enc.encode(e.data ?? "") : e.data;
    const size = e.declaredSize ?? data.length;
    const method = e.deflated ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    const localBytes = Buffer.concat([local, name, data]);
    centrals.push(Buffer.concat([central, name]));
    locals.push(localBytes);
    offset += localBytes.length;
  }
  const cdSize = centrals.reduce((n, c) => n + c.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, ...centrals, eocd]));
}

/**
 * Raw deflate of `prefix`, then `fill` spaces, then `suffix` — built a megabyte block at a time, so a test can
 * make a part that inflates to hundreds of MB from a few hundred KB without holding the inflated bytes itself.
 */
export function deflateWithFill(prefix: string, fill: number, suffix: string): Uint8Array {
  const sync = { finishFlush: zlib.constants.Z_SYNC_FLUSH };
  const MB = 1024 * 1024;
  const block = zlib.deflateRawSync(Buffer.alloc(MB, 0x20), sync);
  const blocks = [zlib.deflateRawSync(Buffer.from(prefix), sync), ...Array.from({ length: Math.floor(fill / MB) }, () => block)];
  if (fill % MB > 0) blocks.push(zlib.deflateRawSync(Buffer.alloc(fill % MB, 0x20), sync));
  blocks.push(zlib.deflateRawSync(Buffer.from(suffix)));
  return new Uint8Array(Buffer.concat(blocks));
}

/**
 * Raw deflate of the concatenated chunks, one chunk at a time (each sync-flushed), so a test can make a part
 * whose inflated XML is tens of MB — 494,331 numbered rows — without holding that text itself.
 */
export function deflateChunks(chunks: Iterable<string>): Uint8Array {
  const sync = { finishFlush: zlib.constants.Z_SYNC_FLUSH };
  const blocks: Buffer[] = [];
  for (const c of chunks) blocks.push(zlib.deflateRawSync(Buffer.from(c), sync));
  blocks.push(zlib.deflateRawSync(Buffer.alloc(0)));
  return new Uint8Array(Buffer.concat(blocks));
}

const MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const OFFICE_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** What a hand-written package holds beyond its one sheet: extra content types, relationships, workbook XML, parts. */
export interface XmlPackageSpec {
  /** The worksheet's inner XML (default: one cell). */
  sheet?: string;
  /** Several worksheets' inner XML (sheets S1, S2, …), instead of `sheet`. */
  sheets?: readonly string[];
  /** The worksheet part's entry, when it is not stored text (a deflated bomb). */
  sheetEntry?: Omit<ZipEntrySpec, "name">;
  /** XML after `<sheets>` in xl/workbook.xml (e.g. `<definedNames>`). */
  workbook?: string;
  /** Extra `<Default>` / `<Override>` elements in [Content_Types].xml. */
  contentTypes?: string;
  /** Extra `<Relationship>` elements in xl/_rels/workbook.xml.rels. */
  rels?: string;
  parts?: readonly ZipEntrySpec[];
}

/**
 * A minimal .xlsx written by hand, part by part — for XML exceljs would never write (a formatted empty row,
 * a renamed VBA part, a merged range over the whole sheet), so the reader is tested on what an attacker can
 * put in a file, not only on what a library produces.
 */
export function xmlPackage(spec: XmlPackageSpec = {}): Uint8Array {
  const sheet = spec.sheet
    ?? `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>POL</t></is></c><c r="B1"><v>3050</v></c></row></sheetData>`;
  const n = spec.sheets?.length ?? 1;
  const ids = Array.from({ length: n }, (_, i) => i + 1);
  const name = (i: number) => (spec.sheets ? `S${i}` : "S");
  return zipBytes([
    {
      name: "[Content_Types].xml",
      data: `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
        + `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
        + `<Default Extension="xml" ContentType="application/xml"/>`
        + `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>`
        + ids.map((i) => `<Override PartName="/xl/worksheets/sheet${i}.xml" `
          + `ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")
        + `${spec.contentTypes ?? ""}</Types>`,
    },
    {
      name: "_rels/.rels",
      data: `<Relationships xmlns="${REL_NS}">`
        + `<Relationship Id="rId1" Type="${OFFICE_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      data: `<workbook xmlns="${MAIN_NS}" xmlns:r="${OFFICE_REL}"><sheets>`
        + ids.map((i) => `<sheet name="${name(i)}" sheetId="${i}" r:id="rId${i}"/>`).join("")
        + `</sheets>${spec.workbook ?? ""}</workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: `<Relationships xmlns="${REL_NS}">`
        + ids.map((i) => `<Relationship Id="rId${i}" Type="${OFFICE_REL}/worksheet" Target="worksheets/sheet${i}.xml"/>`).join("")
        + `${spec.rels ?? ""}</Relationships>`,
    },
    ...(spec.sheets
      ? spec.sheets.map((x, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: `<worksheet xmlns="${MAIN_NS}">${x}</worksheet>` }))
      : [{ name: "xl/worksheets/sheet1.xml", ...(spec.sheetEntry ?? { data: `<worksheet xmlns="${MAIN_NS}">${sheet}</worksheet>` }) }]),
    ...(spec.parts ?? []),
  ]);
}

export const WORKSHEET_OPEN = `<worksheet xmlns="${MAIN_NS}">`;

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
