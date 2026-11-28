import { MAX_LINES_PER_TARIFF } from "../../../core/src/tariff/model.js";
import { issue, type Issue } from "../codes.js";

/**
 * File checks (research D6 "B, file"), run on the raw bytes before anything opens them: the extension
 * (.xlsx or .csv only — macro-enabled and legacy formats are refused by name, unopened), the size and the
 * magic bytes. An .xlsx package is then opened by `package.ts` alone, within the caps below, before any
 * library reads it. Every limit is INVENTED (ASSUMPTIONS.md M1–M3, O12).
 */

export const READ_LIMITS = {
  /** Upload size (research D6, INVENTED; OTM allows 50 MB). */
  maxFileBytes: 10 * 1024 * 1024,
  /** An .xlsx package's parts, as this code inflates them (never as their headers declare): in total… */
  maxUnzippedBytes: 50 * 1024 * 1024,
  /** …and per part (one worksheet's XML, the shared strings). */
  maxPartBytes: 25 * 1024 * 1024,
  maxZipEntries: 10_000,
  maxSheets: 50,
  /** A sheet with more rows than one tariff may hold lines is beyond one import. */
  maxRowsPerSheet: MAX_LINES_PER_TARIFF,
  maxColsPerSheet: 256,
  // Per workbook, counted in the inflated sheet XML before exceljs loads anything (it builds every row,
  // cell, merged cell and defined-name cell as an object, so these bound its memory):
  /** Cells all merged ranges cover: exceljs and the grid expand every merged cell. */
  maxMergedCells: 50_000,
  /** `<row>` elements of all worksheets — formatted empty rows too (the per-sheet cap above counts content). */
  maxRowElements: 50_000,
  /** `<c>` elements of all worksheets. */
  maxCellElements: 250_000,
  /** Cells all defined names' ranges cover (print areas and filters are defined names). */
  maxDefinedNameCells: 500_000,
} as const;

export type FileKind = "xlsx" | "csv";

const MACRO_EXTENSIONS = new Set(["xlsm", "xltm", "xlam", "xla", "xlsb", "xls", "xlt", "xlm"]);
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0];
const startsWith = (b: Uint8Array, magic: readonly number[]) => magic.every((x, i) => b[i] === x);

export function extensionKind(name: string): { kind: FileKind } | { issue: Issue } {
  const ext = /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase() ?? "";
  if (ext === "xlsx" || ext === "csv") return { kind: ext };
  const why = MACRO_EXTENSIONS.has(ext)
    ? `'.${ext}' is a macro-enabled or legacy Excel format and is refused unopened`
    : `'${name}' is not an .xlsx or .csv file`;
  return { issue: issue("INGEST_FILE_TYPE", why) };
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
    const binary = startsWith(bytes, ZIP_MAGIC) || startsWith(bytes, OLE_MAGIC);
    if (binary) issues.push(issue("INGEST_FILE_SIGNATURE", `'${name}' is a binary package, not CSV text`));
    else if (bytes.subarray(0, 8192).includes(0)) {
      issues.push(issue("INGEST_FILE_SIGNATURE", `'${name}' holds NUL bytes, so it is not CSV text`));
    }
    return { kind: ext.kind, issues };
  }
  if (!startsWith(bytes, ZIP_MAGIC)) {
    return { kind: ext.kind, issues: [issue("INGEST_FILE_SIGNATURE", `'${name}' is not a ZIP package, so not an .xlsx workbook`)] };
  }
  return { kind: ext.kind, issues };
}
