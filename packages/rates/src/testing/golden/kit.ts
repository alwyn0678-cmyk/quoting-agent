import type { DiffBucket } from "../../diff.js";
import type { Catalog } from "../../interpret.js";
import type { ImportTariff } from "../../tariff.js";
import type { ActivationReport } from "../../validate.js";
import type { ExpectedLine } from "../score.js";
import { csvBytes, xlsxBytes, type SheetSpec } from "../workbook.js";

/**
 * The golden set's shape (research "Synthetic messy-sheet golden set"): each sheet G01–G12 is described as
 * data — canonical mock-world-style lines (fictional carriers, INVENTED rates), the files rendered from them
 * with the research's layout quirks, the saved mapping(s), and the runs the eval makes: which file through
 * which mapping with which reviewer inputs, and what each must produce (lines, the exact issue list, the
 * reconciliation, the activation state). `scripts/gen-messy-sheets.ts` writes these to `evals/ingest/<id>/`
 * and `evals/ingest/run.ts` checks them. Never imported by runtime code.
 */

/** A canonical line, with the charge codes its freight includes (D3) — recorded on its receipt. */
export type GoldenLine = ExpectedLine & { included?: string[] };

export type GoldenFile =
  | { name: string; kind: "xlsx"; sheets: SheetSpec[] }
  | { name: string; kind: "csv"; text: string; encoding: "utf-8" | "windows-1252" }
  | { name: string; kind: "bytes"; bytes: Uint8Array };

export interface ExpectedTable {
  sheet: string;
  table: number;
  data_rows: number;
  mapped: number;
  skipped: number;
  rejected: number;
  lines: number;
  skipped_by_reason: Record<string, number>;
  rejected_by_code: Record<string, number>;
  balanced: true;
}

export interface GoldenRun {
  name: string;
  file: string;
  mapping: string;
  /** What a reviewer supplies: an end date for an open import (applied as activation would, a preview), row exclusions. */
  reviewer?: { valid_to?: string; exclude_rows?: { sheet: string; row: number }[] };
  /** Overrides the sheet's tenant catalogue. */
  catalog?: Catalog;
  /** The previous active snapshot (a file of the sheet's folder). */
  previous?: string;
  /** pass^k: the run is repeated and must pass every time (G12: 5). */
  repeat?: number;
  /** Must produce exactly the lines and issues of that run (G12: the injected remark changes nothing). */
  same_as?: string;
  expect: {
    /** The stored import's activation state. */
    status: ActivationReport["status"];
    /** With a reviewer end date: the state activation under it would give. */
    preview_status?: ActivationReport["status"];
    /** The stored issue list, exactly (a multiset): "CODE @Sheet!A1", or "CODE" for an issue with no cell. */
    codes: string[];
    reconciliation: ExpectedTable[];
    /** canonical = the sheet's lines; none = no line at all; unscored = not compared; or the lines themselves. */
    lines: "canonical" | "none" | "unscored" | GoldenLine[];
    diff_counts?: Record<DiffBucket, number>;
  };
}

/** G02: the carrier's own "Changed Corridors" tab, read back as the oracle for our diff. */
export interface ChangedCorridorsOracle {
  run: string;
  sheet: string;
  header_row: number;
  places: Record<string, string>;
  equipment: Record<string, string>;
  charges: Record<string, string>;
}

export interface GoldenSheet {
  id: string;
  title: string;
  /** The research's file name (the file is committed as `files[].name`). */
  source_name: string;
  /** The layout quirks it plants (research table, verbatim in substance). */
  quirks: string;
  tenant: string;
  as_of: string;
  catalog: Catalog;
  files: GoldenFile[];
  /** Mapping file name → YAML text. */
  mappings: Record<string, string>;
  /** Previous-snapshot file name → tariffs. */
  previous?: Record<string, ImportTariff[]>;
  lines: GoldenLine[];
  runs: GoldenRun[];
  oracle?: ChangedCorridorsOracle;
}

/** A seeded generator (mulberry32): the same sheet every time. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** A whole number in [lo, hi] on a step. */
export const pick = (r: () => number, lo: number, hi: number, step = 1): number => lo + Math.floor(r() * (Math.floor((hi - lo) / step) + 1)) * step;

/** Cents → "1850.00" (the canonical decimal string). */
export const dec = (cents: number): string => `${Math.trunc(cents / 100)}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;

/** Cents → how a sheet writes it: en "2,950" / "2,950.00", de/pt "1.850,00", bare "4,50". */
export function written(cents: number, style: "en" | "en2" | "de" | "comma"): string {
  const int = String(Math.trunc(cents / 100));
  const frac = String(cents % 100).padStart(2, "0");
  const group = (sep: string) => int.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
  if (style === "en") return group(",");
  if (style === "en2") return `${group(",")}.${frac}`;
  if (style === "de") return `${group(".")},${frac}`;
  return `${int},${frac}`;
}

/** A table's reconciliation as the interpreter must report it. */
export function table(sheet: string, n: number, counts: { data_rows: number; mapped: number; skipped?: Record<string, number>; rejected?: Record<string, number>; lines: number }): ExpectedTable {
  const sum = (o: Record<string, number> = {}) => Object.values(o).reduce((a, b) => a + b, 0);
  return {
    sheet, table: n, data_rows: counts.data_rows, mapped: counts.mapped, skipped: sum(counts.skipped), rejected: sum(counts.rejected),
    lines: counts.lines, skipped_by_reason: counts.skipped ?? {}, rejected_by_code: counts.rejected ?? {}, balanced: true,
  };
}

/** The bytes a golden file is committed as. */
export async function renderFile(f: GoldenFile): Promise<Uint8Array> {
  if (f.kind === "xlsx") return xlsxBytes(f.sheets);
  if (f.kind === "csv") return csvBytes(f.text, f.encoding);
  return f.bytes;
}

/** `expected.json`: everything of a golden sheet except its files and mappings, which are committed beside it. */
export type GoldenExpected = Omit<GoldenSheet, "files" | "mappings" | "previous">;

export const expectedOf = (g: GoldenSheet): GoldenExpected => {
  const { files: _files, mappings: _mappings, previous: _previous, ...rest } = g;
  return rest;
};
