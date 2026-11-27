import { MAX_LINES_PER_TARIFF } from "../../../core/src/tariff/model.js";
import { issue, type Issue } from "../codes.js";

/**
 * File checks (research D6 "B, file"), run on the raw bytes before any reader opens them: the extension
 * (.xlsx or .csv only — macro-enabled and legacy formats are refused by name, unopened), the size, the
 * magic bytes, and for an .xlsx its ZIP central directory alone: a VBA project inside is a macro
 * workbook whatever its name, and the declared unzipped sizes are bounded so a zip bomb never inflates.
 * Every limit is INVENTED (ASSUMPTIONS.md M1–M3).
 */

export const READ_LIMITS = {
  /** Upload size (research D6, INVENTED; OTM allows 50 MB). */
  maxFileBytes: 10 * 1024 * 1024,
  /** Sum of an .xlsx package's declared uncompressed entry sizes. */
  maxUnzippedBytes: 100 * 1024 * 1024,
  maxZipEntries: 10_000,
  maxSheets: 50,
  /** A sheet with more rows than one tariff may hold lines is beyond one import. */
  maxRowsPerSheet: MAX_LINES_PER_TARIFF,
  maxColsPerSheet: 256,
} as const;

export type FileKind = "xlsx" | "csv";

const MACRO_EXTENSIONS = new Set(["xlsm", "xltm", "xlam", "xla", "xlsb", "xls", "xlt", "xlm"]);
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0];
const startsWith = (b: Uint8Array, magic: readonly number[]) => magic.every((x, i) => b[i] === x);

export function extensionKind(name: string): { kind: FileKind } | { issue: Issue } {
  const ext = /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase() ?? "";
  if (ext === "xlsx" || ext === "csv") return { kind: ext };
  const why = MACRO_EXTENSIONS.has(ext) ? `'.${ext}' is a macro-enabled or legacy Excel format and is refused unopened` : `'${name}' is not an .xlsx or .csv file`;
  return { issue: issue("INGEST_FILE_TYPE", why) };
}

/** The entries an .xlsx's central directory declares, or why it is not a readable ZIP. */
function zipDirectory(b: Uint8Array): { names: string[]; unzipped: number } | { error: string } {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  // The end-of-central-directory record sits in the last 22 + 65,535 (comment) bytes.
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65_535); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return { error: "no ZIP directory" };
  const count = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (count === 0xffff || cdOffset === 0xffffffff) return { error: "ZIP64 packages are not accepted" };
  if (count > READ_LIMITS.maxZipEntries) return { error: `${count} ZIP entries (at most ${READ_LIMITS.maxZipEntries})` };
  const names: string[] = [];
  let unzipped = 0;
  let p = cdOffset;
  const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (p + 46 > b.length || view.getUint32(p, true) !== 0x02014b50) return { error: "corrupt ZIP directory" };
    const size = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    if (p + 46 + nameLen > b.length) return { error: "corrupt ZIP directory" };
    names.push(dec.decode(b.subarray(p + 46, p + 46 + nameLen)));
    unzipped += size;
    p += 46 + nameLen + extraLen + commentLen;
  }
  return { names, unzipped };
}

/** Every check that applies, in order; an empty list means the bytes may be opened as `kind`. */
export function checkFile(name: string, bytes: Uint8Array): { kind: FileKind; issues: Issue[] } | { kind: null; issues: Issue[] } {
  const ext = extensionKind(name);
  if ("issue" in ext) return { kind: null, issues: [ext.issue] };
  const issues: Issue[] = [];
  if (bytes.length > READ_LIMITS.maxFileBytes) {
    issues.push(issue("INGEST_FILE_TOO_BIG", `${bytes.length} bytes (at most ${READ_LIMITS.maxFileBytes})`));
    return { kind: ext.kind, issues };
  }
  if (ext.kind === "csv") {
    if (startsWith(bytes, ZIP_MAGIC) || startsWith(bytes, OLE_MAGIC)) issues.push(issue("INGEST_FILE_SIGNATURE", `'${name}' is a binary package, not CSV text`));
    else if (bytes.subarray(0, 8192).includes(0)) issues.push(issue("INGEST_FILE_SIGNATURE", `'${name}' holds NUL bytes, so it is not CSV text`));
    return { kind: ext.kind, issues };
  }
  if (!startsWith(bytes, ZIP_MAGIC)) return { kind: ext.kind, issues: [issue("INGEST_FILE_SIGNATURE", `'${name}' is not a ZIP package, so not an .xlsx workbook`)] };
  const dir = zipDirectory(bytes);
  if ("error" in dir) return { kind: ext.kind, issues: [issue("INGEST_FILE_SIGNATURE", `'${name}': ${dir.error}`)] };
  if (dir.names.some((n) => /vbaProject\.bin$|^xl\/macrosheets\//i.test(n))) {
    issues.push(issue("INGEST_FILE_TYPE", `'${name}' holds a VBA project or macro sheets: a macro-enabled workbook, refused unopened`));
  } else if (!dir.names.includes("[Content_Types].xml") || !dir.names.includes("xl/workbook.xml")) {
    issues.push(issue("INGEST_FILE_SIGNATURE", `'${name}' is a ZIP package but not an Excel workbook`));
  }
  if (dir.unzipped > READ_LIMITS.maxUnzippedBytes) {
    issues.push(issue("INGEST_FILE_TOO_BIG", `'${name}' unzips to ${dir.unzipped} bytes (at most ${READ_LIMITS.maxUnzippedBytes})`));
  }
  return { kind: ext.kind, issues };
}
