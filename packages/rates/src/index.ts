import { issue, type Issue, type IssueCode } from "./codes.js";
import { diffTariffs, type DiffReport } from "./diff.js";
import { interpret, reconciliationRecord, type InterpretOptions, type InterpretResult, type ReconciliationRecord } from "./interpret.js";
import { mappingFingerprint, matchMapping, type MappingSpec } from "./mapping.js";
import { readRateFile, type RateFile } from "./read/index.js";
import type { ImportTariff } from "./tariff.js";
import { activationOf, importIssues, previewReviewerValidTo, type ActivationReport, type ReviewerPreview } from "./validate.js";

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
  interpret, reconcileTable, reconciliationRecord,
  type InterpretOptions, type InterpretResult, type Catalog, type RowOutcome, type LineProvenance, type TableReconciliation, type ReconciliationRecord,
} from "./interpret.js";
export { closeTariff, isOpenEnded, type ImportTariff } from "./tariff.js";
export {
  importRecord, parseStoredImport, recordViolations, DiffReportSchema, ReconciliationRecordSchema, StoredIssueSchema, TableReconciliationSchema,
  type ImportRecord, type StoredIssue,
} from "./record.js";
export { diffTariffs, type DiffReport, type DiffRow, type DiffChange, type DiffBucket, type LaneCoverage } from "./diff.js";
export {
  activationReport, activationOf, importIssues, previewReviewerValidTo, checkReviewerValidTo, diffWarnings,
  BLOCKING_CODES, WARNING_CODES, RATE_JUMP_PCT, MAX_REVIEWER_SPAN_DAYS, REVIEWER_CELL,
  type ActivationReport, type ReviewerPreview,
} from "./validate.js";

export interface ImportOptions extends InterpretOptions {
  /** The tenant's active snapshot for the tariffs this mapping writes (empty on a first import). */
  previous?: readonly ImportTariff[];
  /** Warning codes a named reviewer has acknowledged. */
  acknowledged?: readonly IssueCode[];
  /** Preview only: a reviewer's end date for an open-ended import, shown as `preview` — never stored, never
   *  applied to `result`; the database applies the reviewer's date at activation. */
  reviewerValidTo?: string;
}

export interface ImportReport {
  file: { name: string; bytes: number; sha256: string | null };
  mapping: { id: string; version: number; fingerprint: string };
  result: InterpretResult;
  diff: DiffReport;
  /** Every issue the import stores: the interpreter's, the diff's warnings and INGEST_NO_LINES. */
  issues: Issue[];
  /** The reconciliation as the import stores it. */
  reconciliation: ReconciliationRecord;
  activation: ActivationReport;
  /** With `reviewerValidTo`: what activation under that date would produce. */
  preview?: ReviewerPreview;
}

const empty = (issues: InterpretResult["issues"]): InterpretResult => ({ tariffs: [], rows: [], issues, lines: [], reconciliation: [] });

/**
 * One import, end to end and offline: file checks → grid → the mapping's fingerprint → interpreter →
 * diff against `previous` → the one issue list it stores → activation state. A refused file or a template
 * that does not fit the file is never interpreted: its issues block.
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
  const issues = importIssues(result, diff);
  const acknowledged = options.acknowledged ?? [];
  return {
    file: { name: file.name, bytes: file.bytes.length, sha256: read.ok ? read.grid.file.sha256 : null },
    mapping: { id: mapping.mapping, version: mapping.version, fingerprint: mappingFingerprint(mapping) },
    result,
    diff,
    issues,
    reconciliation: reconciliationRecord(result.reconciliation),
    activation: activationOf(issues, acknowledged),
    ...(options.reviewerValidTo !== undefined ? { preview: previewReviewerValidTo(result.tariffs, issues, options.reviewerValidTo, acknowledged) } : {}),
  };
}
