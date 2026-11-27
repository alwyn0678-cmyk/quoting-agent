import type { TariffWire } from "../../core/src/tariff/model.js";
import { issue, type IssueCode } from "./codes.js";
import { diffTariffs, type DiffReport } from "./diff.js";
import { interpret, type InterpretOptions, type InterpretResult } from "./interpret.js";
import { mappingFingerprint, matchMapping, type MappingSpec } from "./mapping.js";
import { readRateFile, type RateFile } from "./read/index.js";
import { activationReport, type ActivationReport } from "./validate.js";

/**
 * `packages/rates` — P2a rate ingestion, deterministic (no model anywhere): an uploaded rate sheet and a
 * saved mapping template become canonical tariffs with receipts, an outcome per source row, every
 * issue with its cell, the diff against the active snapshot and the activation state. Activation itself
 * is a reviewer's act (the database RPC), never this package's.
 */

export { ISSUE_CODES, severityOf, type Issue, type IssueCode, type Severity } from "./codes.js";
export { readRateFile, READ_LIMITS, type RateFile, type ReadOptions, type ReadResult, type CsvDialect } from "./read/index.js";
export type { Grid, GridSheet, GridCell, CellType } from "./read/grid.js";
export {
  parseMappingYaml, parseMappingJson, mappingToJson, mappingFingerprint, matchMapping, selectMapping,
  type MappingSpec, type MappingResult,
} from "./mapping.js";
export {
  interpret, reconcileTable,
  type InterpretOptions, type InterpretResult, type Catalog, type RowOutcome, type LineProvenance, type TableReconciliation,
} from "./interpret.js";
export { diffTariffs, type DiffReport, type DiffRow, type DiffChange, type DiffBucket, type LaneCoverage } from "./diff.js";
export {
  activationReport, checkReviewerValidTo, diffWarnings, BLOCKING_CODES, WARNING_CODES, RATE_JUMP_PCT, MAX_REVIEWER_SPAN_DAYS,
  type ActivationReport,
} from "./validate.js";

export interface ImportOptions extends InterpretOptions {
  /** The tenant's active snapshot for the tariffs this mapping writes (empty on a first import). */
  previous?: readonly TariffWire[];
  /** Warning codes a named reviewer has acknowledged. */
  acknowledged?: readonly IssueCode[];
}

export interface ImportReport {
  file: { name: string; bytes: number; sha256: string | null };
  mapping: { id: string; version: number; fingerprint: string };
  result: InterpretResult;
  diff: DiffReport;
  activation: ActivationReport;
}

const empty = (issues: InterpretResult["issues"]): InterpretResult => ({ tariffs: [], rows: [], issues, lines: [], reconciliation: [] });

/**
 * One import, end to end and offline: file checks → grid → the mapping's fingerprint → interpreter →
 * diff against `previous` → activation state. A refused file or a template that does not fit the file
 * is never interpreted: its issues block.
 */
export async function importRateFile(file: RateFile, mapping: MappingSpec, options: ImportOptions): Promise<ImportReport> {
  const read = await readRateFile(file, mapping.csv ? { csv: mapping.csv } : {});
  let result: InterpretResult;
  if (!read.ok) result = empty(read.issues);
  else {
    const fit = matchMapping(mapping, read.grid);
    result = fit.ok
      ? interpret(read.grid, mapping, options)
      : empty(fit.reasons.map((why) => issue("INGEST_MAPPING_MISMATCH", `mapping ${mapping.mapping}@${mapping.version} does not fit this file: ${why}`)));
  }
  const diff = diffTariffs(options.previous ?? [], result.tariffs, result.lines);
  return {
    file: { name: file.name, bytes: file.bytes.length, sha256: read.ok ? read.grid.file.sha256 : null },
    mapping: { id: mapping.mapping, version: mapping.version, fingerprint: mappingFingerprint(mapping) },
    result,
    diff,
    activation: activationReport(result, diff, options.acknowledged ?? []),
  };
}
