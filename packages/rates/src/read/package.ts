import { crc32, inflateRawSync } from "node:zlib";
import { issue, type Issue } from "../codes.js";
import { READ_LIMITS } from "./checks.js";
import { colNumber } from "./grid.js";

/**
 * An .xlsx package, opened by this code before any library sees a byte of it (research D6 "B, file";
 * invariant 3). The ZIP's own headers are never trusted: the central directory is walked here, strictly
 * (one end record that the directory ends at, no ZIP64, no encryption, stored or deflated parts only, no
 * part named twice), and every part is inflated here with a hard cap per part and in total — so a file
 * whose headers declare 1,000 bytes and inflate to 300 MB stops at the cap (INGEST_TOO_LARGE). Then the
 * inflated parts are checked by content:
 *  - a VBA project or macro sheet is found by its content type or relationship type, not only its name
 *    (a macro workbook whatever its name: INGEST_FILE_TYPE);
 *  - ranges exceljs expands cell by cell — merged cells, column definitions, defined names — are bounded
 *    first (INGEST_TOO_LARGE), since a one-line range over the whole sheet would otherwise exhaust memory.
 * exceljs then reads a stored (uncompressed) copy of exactly these parts (`packStored`), so it can inflate
 * nothing this code did not measure. Every limit is INVENTED (ASSUMPTIONS.md O12).
 */

export interface PackagePart {
  /** As the reader library sees it: a leading "/" dropped. */
  name: string;
  bytes: Uint8Array;
}

export type Opened = { parts: PackagePart[] } | { issues: Issue[] };

/** Excel's own last column (XFD): no real column definition reaches past it. */
export const EXCEL_MAX_COLS = 16_384;

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const MACRO_NAME = /vbaProject\.bin$|^xl\/macrosheets\//i;
const MACRO_TYPE = /vbaProject|vbaData|macroEnabled|macrosheet/i;

interface DirEntry {
  name: string;
  method: number;
  compressed: number;
  declared: number;
  localOffset: number;
}

/** The central directory, read strictly; a string says why the bytes are not a package we read. */
function directory(b: Uint8Array): DirEntry[] | string {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  // The end record sits in the last 22 + 65,535 (comment) bytes.
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65_535); i--) {
    if (view.getUint32(i, true) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return "no ZIP directory";
  const [disk, cdDisk, onDisk, count] = [4, 6, 8, 10].map((o) => view.getUint16(eocd + o, true)) as [number, number, number, number];
  const [cdSize, cdOffset] = [view.getUint32(eocd + 12, true), view.getUint32(eocd + 16, true)];
  if ([onDisk, count].includes(0xffff) || [cdSize, cdOffset].includes(0xffffffff)) return "ZIP64 packages are not accepted";
  if (disk !== 0 || cdDisk !== 0 || onDisk !== count) return "multi-disk ZIP packages are not accepted";
  if (count > READ_LIMITS.maxZipEntries) return `${count} ZIP entries (at most ${READ_LIMITS.maxZipEntries})`;
  // The directory must end exactly at the end record: no bytes a reader could shift its offsets by.
  if (cdOffset + cdSize !== eocd) return "corrupt ZIP directory (it does not end at its end record)";
  const entries: DirEntry[] = [];
  const seen = new Set<string>();
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > eocd || view.getUint32(p, true) !== CENTRAL) return "corrupt ZIP directory";
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const [nameLen, extraLen, commentLen] = [28, 30, 32].map((o) => view.getUint16(p + o, true)) as [number, number, number];
    if (p + 46 + nameLen > eocd) return "corrupt ZIP directory";
    const raw = b.subarray(p + 46, p + 46 + nameLen);
    // Bit 11: the name is UTF-8; otherwise one byte per character, as the reader library decodes it.
    const decoded = flags & 0x800 ? new TextDecoder().decode(raw) : Array.from(raw, (c) => String.fromCharCode(c)).join("");
    const name = decoded.replace(/^\//, "");
    if (flags & 0x1) return `'${name.slice(0, 80)}' is encrypted`;
    if (method !== 0 && method !== 8) return `'${name.slice(0, 80)}' uses compression method ${method} (only stored and deflate are read)`;
    if (seen.has(name)) return `two parts are named '${name.slice(0, 80)}'`;
    seen.add(name);
    const [compressed, declared, localOffset] = [20, 24, 42].map((o) => view.getUint32(p + o, true)) as [number, number, number];
    entries.push({ name, method, compressed, declared, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  if (p !== eocd) return "corrupt ZIP directory (its entries do not fill it)";
  return entries;
}

/** One part's bytes, inflated here within `limit` bytes; `over` past it; `error` when they are not where the directory says. */
function inflatePart(b: Uint8Array, e: DirEntry, limit: number): { bytes: Uint8Array } | { over: true } | { error: string } {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const lo = e.localOffset;
  if (lo + 30 > b.length || view.getUint32(lo, true) !== LOCAL) return { error: `'${e.name}': no local header where the directory says` };
  const start = lo + 30 + view.getUint16(lo + 26, true) + view.getUint16(lo + 28, true);
  if (start + e.compressed > b.length) return { error: `'${e.name}' runs past the end of the file` };
  const data = b.subarray(start, start + e.compressed);
  if (e.method === 0) return data.length > limit ? { over: true } : { bytes: data };
  try {
    // maxOutputLength stops the inflater as soon as its output passes the limit (ERR_BUFFER_TOO_LARGE).
    const out = inflateRawSync(data, { maxOutputLength: Math.max(1, limit) });
    return out.length > limit ? { over: true } : { bytes: new Uint8Array(out.buffer, out.byteOffset, out.length) };
  } catch (err) {
    if ((err as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") return { over: true };
    return { error: `'${e.name}' does not inflate (${err instanceof Error ? err.message.slice(0, 80) : "corrupt"})` };
  }
}

const NAMED: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" };

/** XML character and entity references decoded, as an XML parser would before a library reads the value. */
export function decodeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[a-z]+);/g, (m, ref: string) => {
    if (ref[0] !== "#") return NAMED[ref] ?? m;
    const n = ref[1] === "x" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
    return n <= 0x10ffff ? String.fromCodePoint(n) : m;
  });
}

/** Every value of `attr` on every `<tag …>` element of an XML text, decoded. */
function attrValues(xml: string, tag: string, attr: string): string[] {
  const out: string[] = [];
  const attrRe = new RegExp(`(?:^|\\s)${attr}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  for (const m of xml.matchAll(new RegExp(`<${tag}\\b([^>]*)>`, "g"))) {
    const a = attrRe.exec(m[1]!);
    if (a) out.push(decodeXml(a[1] ?? a[2] ?? ""));
  }
  return out;
}

/** "A1:IV5000", "$A$1:$XFD$1048576" → its corners; letters of any length (a library reads \w+), null if not a range. */
function cornersOf(ref: string): { rows: number; cols: number; bottom: number; right: number } | null {
  const m = /^\$?([A-Za-z]+)\$?(\d+)(?::\$?([A-Za-z]+)\$?(\d+))?$/.exec(ref.trim());
  if (!m) return null;
  const col = (letters: string) => (letters.length > 3 ? Infinity : colNumber(letters.toUpperCase()) ?? Infinity);
  const [c1, r1, c2, r2] = [col(m[1]!), Number(m[2]), col(m[3] ?? m[1]!), Number(m[4] ?? m[2])];
  return { rows: Math.abs(r2 - r1) + 1, cols: Math.abs(c2 - c1) + 1, bottom: Math.max(r1, r2), right: Math.max(c1, c2) };
}

const text = (p: PackagePart): string => new TextDecoder().decode(p.bytes);

/** A macro workbook, by its parts' names, content types or relationship types. */
function macroPart(parts: readonly PackagePart[]): string | null {
  const named = parts.find((p) => MACRO_NAME.test(p.name));
  if (named) return `part '${named.name}'`;
  const types = parts.find((p) => p.name === "[Content_Types].xml");
  const typed = types ? [...attrValues(text(types), "Default", "ContentType"), ...attrValues(text(types), "Override", "ContentType")] : [];
  const macroType = typed.find((t) => MACRO_TYPE.test(t));
  if (macroType) return `content type '${macroType.slice(0, 80)}'`;
  for (const rels of parts.filter((p) => p.name.endsWith(".rels"))) {
    const rel = attrValues(text(rels), "Relationship", "Type").find((t) => MACRO_TYPE.test(t));
    if (rel) return `relationship '${rel.slice(0, 100)}' in ${rels.name}`;
  }
  return null;
}

/** Ranges exceljs would expand cell by cell, bounded: merges and column definitions per sheet, defined names. */
function expansionTooLarge(parts: readonly PackagePart[]): string | null {
  const L = READ_LIMITS;
  const sheetArea = L.maxRowsPerSheet * L.maxColsPerSheet;
  // exceljs reads a part as a worksheet when its name contains xl/worksheets/sheetN.xml.
  for (const p of parts.filter((x) => /xl\/worksheets\/sheet\d+\.xml/.test(x.name))) {
    const xml = text(p);
    let merged = 0;
    for (const ref of attrValues(xml, "mergeCell", "ref")) {
      const r = cornersOf(ref);
      if (!r || r.bottom > L.maxRowsPerSheet || r.right > L.maxColsPerSheet) {
        return `${p.name}: merged range '${ref.slice(0, 40)}' reaches past ${L.maxRowsPerSheet} rows × ${L.maxColsPerSheet} columns`;
      }
      merged += r.rows * r.cols;
      if (merged > L.maxMergedCellsPerSheet) return `${p.name}: merged ranges cover more than ${L.maxMergedCellsPerSheet} cells`;
    }
    for (const col of [...attrValues(xml, "col", "min"), ...attrValues(xml, "col", "max")]) {
      const n = parseInt(col, 10); // as exceljs reads it
      if (n > EXCEL_MAX_COLS) return `${p.name}: a column definition reaches column ${n} (Excel's last is ${EXCEL_MAX_COLS})`;
    }
  }
  const workbook = parts.find((p) => p.name === "xl/workbook.xml");
  for (const m of workbook ? text(workbook).matchAll(/<definedName\b[^>]*>([\s\S]*?)<\/definedName>/g) : []) {
    for (const ref of decodeXml(m[1]!).matchAll(/\$?[A-Za-z]+\$?\d+\s*:\s*\$?[A-Za-z]+\$?\d+/g)) {
      const r = cornersOf(ref[0].replace(/\s+/g, ""));
      if (!r || r.rows * r.cols > sheetArea) {
        return `xl/workbook.xml: defined name range '${ref[0].slice(0, 40)}' covers more than ${sheetArea} cells`;
      }
    }
  }
  return null;
}

/** Open an .xlsx package (its ZIP magic already checked): its parts, inflated within the caps, or why not. */
export function openPackage(fileName: string, bytes: Uint8Array): Opened {
  const refuse = (code: Parameters<typeof issue>[0], why: string): Opened => ({ issues: [issue(code, `'${fileName}': ${why}`)] });
  const dir = directory(bytes);
  if (typeof dir === "string") return refuse("INGEST_FILE_SIGNATURE", dir);
  const declared = dir.reduce((n, e) => n + e.declared, 0);
  if (declared > READ_LIMITS.maxUnzippedBytes) {
    return refuse("INGEST_TOO_LARGE", `its headers declare ${declared} bytes unzipped (at most ${READ_LIMITS.maxUnzippedBytes})`);
  }
  const named = dir.find((e) => MACRO_NAME.test(e.name));
  const macroWhy = (what: string) => `holds a VBA project or macro sheets (${what}): a macro-enabled workbook, refused unopened`;
  if (named) return refuse("INGEST_FILE_TYPE", macroWhy(`part '${named.name}'`));
  const parts: PackagePart[] = [];
  let total = 0;
  for (const e of dir) {
    const limit = Math.min(READ_LIMITS.maxPartBytes, READ_LIMITS.maxUnzippedBytes - total);
    const got = inflatePart(bytes, e, limit);
    if ("error" in got) return refuse("INGEST_FILE_UNREADABLE", got.error);
    if ("over" in got) {
      return limit < READ_LIMITS.maxPartBytes
        ? refuse("INGEST_TOO_LARGE", `its parts inflate past ${READ_LIMITS.maxUnzippedBytes} bytes in total (at '${e.name}')`)
        : refuse("INGEST_TOO_LARGE", `${e.name} inflates past ${READ_LIMITS.maxPartBytes} bytes (at most per part)`);
    }
    total += got.bytes.length;
    parts.push({ name: e.name, bytes: got.bytes });
  }
  const macro = macroPart(parts);
  if (macro) return refuse("INGEST_FILE_TYPE", macroWhy(macro));
  if (!parts.some((p) => p.name === "[Content_Types].xml") || !parts.some((p) => p.name === "xl/workbook.xml")) {
    return refuse("INGEST_FILE_SIGNATURE", "a ZIP package but not an Excel workbook");
  }
  const big = expansionTooLarge(parts);
  if (big) return refuse("INGEST_TOO_LARGE", big);
  return { parts };
}

/** The parts as a stored (uncompressed) ZIP, with UTF-8 names and true CRCs: what exceljs is given to read. */
export function packStored(parts: readonly PackagePart[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const p of parts) {
    const name = Buffer.from(p.name, "utf8");
    const crc = crc32(p.bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(p.bytes.length, 18);
    local.writeUInt32LE(p.bytes.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(p.bytes.length, 20);
    central.writeUInt32LE(p.bytes.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, Buffer.from(p.bytes.buffer, p.bytes.byteOffset, p.bytes.length));
    centrals.push(central, name);
    offset += 30 + name.length + p.bytes.length;
  }
  const cdSize = centrals.reduce((n, c) => n + c.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD, 0);
  eocd.writeUInt16LE(parts.length, 8);
  eocd.writeUInt16LE(parts.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}
