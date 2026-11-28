import { issue, type Issue, type IssueCode } from "./codes.js";
import { diffTariffs, type DiffReport } from "./diff.js";
import { interpret, reconciliationRecord, type InterpretOptions, type InterpretResult, type ReconciliationRecord } from "./interpret.js";
import { mappingFingerprint, matchMapping, type MappingSpec } from "./mapping.js";
import { readRateFile, type RateFile } from "./read/index.js";
import type { ActiveSnapshots } from "./record.js";
import type { ImportTariff } from "./tariff.js";
import { activationOf, importIssues, previewReviewerValidTo, type ActivationReport, type ReviewerPreview } from "./validate.js";

/**
 * `packages/rates` — P2a rate ingestion, deterministic (no model anywhere): an uploaded rate sheet and a
 * saved mapping template become canonical tariffs with receipts, an outcome per source row, every
 * issue with its cell, the diff against the active snapshots and the activation state. Activation itself
 * is a reviewer's act (the database RPC), never this package's. What is stored is diffed against the
 * database's own active snapshots of the mapping (`active`, from get_mapping_active_snapshots); `previous`
 * (a file) is for offline previews only, and a report made with it cannot be stored (`importRecord`).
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
  importRecord, parseStoredImport, parseActiveSnapshots, recordViolations,
  DiffReportSchema, ProvenanceRecordSchema, ReconciliationRecordSchema, StoredIssueSchema, TableReconciliationSchema,
  type ActiveSnapshots, type DiffBase, type ImportRecord, type RecordTariff, type StoredIssue,
} from "./record.js";
export { diffTariffs, type DiffReport, type DiffRow, type DiffChange, type DiffBucket, type LaneCoverage } from "./diff.js";
export {
  activationReport, activationOf, importIssues, previewReviewerValidTo, checkReviewerValidTo, diffWarnings,
  BLOCKING_CODES, WARNING_CODES, RATE_JUMP_PCT, MAX_REVIEWER_SPAN_DAYS, REVIEWER_CELL,
  type ActivationReport, type ReviewerPreview,
} from "./validate.js";

export interface ImportOptions extends InterpretOptions {
  /** The tenant's active snapshots of this mapping, from the database (`parseActiveSnapshots`): the diff's base,
   *  recorded on the report. Exclusive with `previous`. */
  active?: ActiveSnapshots;
  /** Offline preview only: a snapshot to diff against from a file. A report made with it is never stored. */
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
  /** What the diff was computed against: the database's active snapshots of the mapping (none: a first import),
   *  or null when it was not the database's (offline, with or without `previous`). */
  diff_base: { mapping_id: string; snapshots: { id: string; tariff_id: string; version: string; content_hash: string }[] } | null;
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
  const { active } = options;
  if (active && options.previous) throw new Error("importRateFile: the diff's base is the database's active snapshots or a file, not both");
  if (active && active.mapping_id !== mapping.mapping) {
    throw new Error(`importRateFile: the active snapshots of mapping ${active.mapping_id} are not a base for ${mapping.mapping}`);
  }
  const read = await readRateFile(file, mapping.csv ? { csv: mapping.csv } : {});
  let result: InterpretResult;
  if (!read.ok) result = empty(read.issues);
  else {
    const fit = matchMapping(mapping, read.grid);
    result = fit.ok
      ? interpret(read.grid, mapping, options)
      : empty(fit.reasons.map((why) => issue("INGEST_MAPPING_MISMATCH", `mapping ${mapping.mapping}@${mapping.version} does not fit this file: ${why}`)));
  }
  const diff = diffTariffs(active ? active.snapshots.map((x) => x.tariff) : options.previous ?? [], result.tariffs, result.lines);
  const issues = importIssues(result, diff);
  const acknowledged = options.acknowledged ?? [];
  return {
    file: { name: file.name, bytes: file.bytes.length, sha256: read.ok ? read.grid.file.sha256 : null },
    mapping: { id: mapping.mapping, version: mapping.version, fingerprint: mappingFingerprint(mapping) },
    result,
    diff,
    diff_base: active
      ? { mapping_id: active.mapping_id, snapshots: active.snapshots.map(({ id, tariff_id, version, content_hash }) => ({ id, tariff_id, version, content_hash })) }
      : null,
    issues,
    reconciliation: reconciliationRecord(result.reconciliation),
    activation: activationOf(issues, acknowledged),
    ...(options.reviewerValidTo !== undefined ? { preview: previewReviewerValidTo(result.tariffs, issues, options.reviewerValidTo, acknowledged) } : {}),
  };
}
