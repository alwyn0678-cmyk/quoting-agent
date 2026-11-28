import { createHash } from "node:crypto";
import { issue, type Issue } from "../codes.js";
import { checkFile } from "./checks.js";
import { readCsv, type CsvDialect } from "./csv.js";
import type { Grid } from "./grid.js";
import { openPackage } from "./package.js";
import { readXlsx } from "./xlsx.js";

/**
 * Read an uploaded rate file into a grid (P2a design §1): the file checks first — a refused file is
 * never opened — then, for an .xlsx, the package opened by this code within its caps, then the reader for
 * its kind. The file is untrusted data throughout (invariant 3): nothing in it is executed, evaluated or
 * followed, and no library inflates a byte of it.
 */

export { READ_LIMITS } from "./checks.js";
export type { CsvDialect } from "./csv.js";

export interface RateFile {
  name: string;
  bytes: Uint8Array;
}

export interface ReadOptions {
  /** Required for a .csv: its dialect is declared (by the mapping), never guessed. */
  csv?: CsvDialect;
}

export type ReadResult = { ok: true; grid: Grid } | { ok: false; issues: Issue[] };

export async function readRateFile(file: RateFile, options: ReadOptions = {}): Promise<ReadResult> {
  const checked = checkFile(file.name, file.bytes);
  if (checked.kind === null || checked.issues.length > 0) return { ok: false, issues: checked.issues };
  let read;
  if (checked.kind === "csv") {
    if (!options.csv) {
      const why = "a CSV needs a declared delimiter and encoding (the mapping's csv block)";
      return { ok: false, issues: [issue("INGEST_FILE_UNREADABLE", why)] };
    }
    read = readCsv(file.bytes, options.csv);
  } else {
    const opened = openPackage(file.name, file.bytes);
    if ("issues" in opened) return { ok: false, issues: opened.issues };
    read = await readXlsx(opened.parts, opened.formulaCells);
  }
  if ("issues" in read) return { ok: false, issues: read.issues };
  const sha256 = createHash("sha256").update(file.bytes).digest("hex");
  return { ok: true, grid: { file: { name: file.name, kind: checked.kind, sha256, bytes: file.bytes.length }, sheets: read.sheets } };
}
