import { createHash } from "node:crypto";
import { z } from "zod";
import { TariffModeSchema } from "../../core/src/tariff/model.js";
import type { Issue } from "./codes.js";
import type { DiffReport } from "./diff.js";
import type { ReconciliationRecord } from "./interpret.js";
import { mappingToJson, type MappingSpec } from "./mapping.js";
import type { RateFile } from "./read/index.js";
import type { ImportTariff } from "./tariff.js";
import type { ImportReport } from "./index.js";

/**
 * One import as the database stores it: the arguments of `create_rate_import` (migration 0036 §4), built from
 * an `ImportReport` — the CLI's `--upload` and the dashboard's upload send exactly this. What is stored is
 * the report's own data, unchanged: `issues` = the one complete issue list, `reconciliation` = the
 * `{ tables, totals }` object, `tariffs` = the candidate tariffs (open-ended under INGEST_UFN), `diff` = the
 * `DiffReport`. The zod schemas below are the stored jsonb shapes — the source of truth a reader of
 * rate_imports (the dashboard) parses with; `recordViolations` repeats the checks the RPC makes, so a record
 * that passes here is one 0036 accepts.
 */

export interface ImportRecord {
  p_tenant_id: string;
  p_file_sha256: string;
  p_file_name: string;
  p_mapping_id: string;
  p_mapping_version: number;
  p_mapping_spec: unknown;
  p_mapping_fingerprint: string;
  p_issues: Issue[];
  p_reconciliation: ReconciliationRecord;
  p_tariffs: ImportTariff[];
  p_diff: DiffReport;
  p_created_by: string;
}

export function importRecord(report: ImportReport, file: RateFile, mapping: MappingSpec, meta: { tenantId: string; createdBy: string }): ImportRecord {
  const foreign = report.result.tariffs.find((t) => t.tenant_id !== meta.tenantId);
  if (foreign) throw new Error(`tariff '${foreign.id}' was interpreted for tenant '${foreign.tenant_id}', not '${meta.tenantId}'`);
  if (report.mapping.id !== mapping.mapping || report.mapping.version !== mapping.version) throw new Error("the report was made with another mapping");
  return {
    p_tenant_id: meta.tenantId,
    p_file_sha256: report.file.sha256 ?? createHash("sha256").update(file.bytes).digest("hex"),
    p_file_name: file.name,
    p_mapping_id: mapping.mapping,
    p_mapping_version: mapping.version,
    p_mapping_spec: mappingToJson(mapping),
    p_mapping_fingerprint: report.mapping.fingerprint,
    p_issues: report.issues,
    p_reconciliation: report.reconciliation,
    p_tariffs: report.result.tariffs,
    p_diff: report.diff,
    p_created_by: meta.createdBy,
  };
}

// ── The stored jsonb shapes ──────────────────────────────────────────────────────────────────────────
const count = z.number().int().min(0);

export const StoredIssueSchema = z.object({
  code: z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/),
  severity: z.enum(["block", "warn"]),
  message: z.string(),
  cell: z.string().optional(),
}).strict();

export type StoredIssue = z.infer<typeof StoredIssueSchema>;

export const TableReconciliationSchema = z.object({
  sheet: z.string(), table: z.number().int().min(1), data_rows: count, mapped: count, skipped: count, rejected: count, lines: count,
  skipped_by_reason: z.record(z.string(), count), rejected_by_code: z.record(z.string(), count), balanced: z.boolean(),
}).strict();

export const ReconciliationRecordSchema = z.object({
  tables: z.array(TableReconciliationSchema),
  totals: z.object({ mapped: count, skipped: count, rejected: count, lines: count }).strict(),
}).strict();

const DiffSideSchema = z.object({
  tariff_id: z.string(), line_id: z.string(), valid_from: z.string(), valid_to: z.string().nullable(), amount: z.string(), source: z.string(),
}).strict();

export const DiffReportSchema = z.object({
  rows: z.array(z.object({
    bucket: z.enum(["ADDED", "REMOVED", "CHANGED", "VALIDITY_ONLY"]),
    key: z.object({ mode: z.string(), carrier: z.string(), origin: z.string(), destination: z.string(), equipment: z.string(), charge: z.string(), price_kind: z.string() }).strict(),
    key_text: z.string(),
    old: DiffSideSchema.nullable(),
    new: DiffSideSchema.nullable(),
    changes: z.array(z.object({ field: z.string(), old: z.string().nullable(), new: z.string().nullable(), delta: z.string().nullable(), delta_pct: z.string().nullable() }).strict()),
    max_abs_delta_pct: z.string().nullable(),
  }).strict()),
  counts: z.object({ ADDED: count, REMOVED: count, CHANGED: count, VALIDITY_ONLY: count, UNCHANGED: count }).strict(),
  coverage: z.array(z.object({
    mode: z.string(), carrier: z.string(), origin: z.string(), destination: z.string(), before: z.array(z.string()), after: z.array(z.string()),
    status: z.enum(["kept", "added", "dropped", "changed"]),
  }).strict()),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();

// The schemas and the producer's types are one shape (a compile-time check, both ways; an issue's code is any
// UPPER_SNAKE code when read back, since a stored import may carry a code this version does not know).
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const _shapes: [Same<z.infer<typeof DiffReportSchema>, DiffReport>, Same<z.infer<typeof ReconciliationRecordSchema>, ReconciliationRecord>, [Issue] extends [z.infer<typeof StoredIssueSchema>] ? true : false] = [true, true, true];
void _shapes;

/** A stored import's issues, reconciliation and diff read back (rate_imports jsonb), or why they do not parse. */
export function parseStoredImport(row: { issues: unknown; reconciliation: unknown; diff: unknown }):
  { ok: true; issues: StoredIssue[]; reconciliation: ReconciliationRecord; diff: DiffReport } | { ok: false; errors: string[] } {
  const parts = { issues: z.array(StoredIssueSchema).safeParse(row.issues), reconciliation: ReconciliationRecordSchema.safeParse(row.reconciliation), diff: DiffReportSchema.safeParse(row.diff) };
  const errors = Object.entries(parts).flatMap(([k, r]) => (r.success ? [] : r.error.issues.slice(0, 5).map((i) => `${k}.${i.path.join(".")}: ${i.message}`)));
  if (errors.length > 0 || !parts.issues.success || !parts.reconciliation.success || !parts.diff.success) return { ok: false, errors };
  return { ok: true, issues: parts.issues.data, reconciliation: parts.reconciliation.data, diff: parts.diff.data };
}

const MODES = new Set<string>(TariffModeSchema.options);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The checks `create_rate_import` (0036 §4) makes on its arguments, in order: what it would refuse, or []. */
export function recordViolations(r: ImportRecord): string[] {
  const out: string[] = [];
  if (!/^[0-9a-f]{64}$/.test(r.p_file_sha256)) out.push("file_sha256 is not 64 hex characters");
  if (r.p_file_name.length < 1 || r.p_file_name.length > 255) out.push("file_name is not 1–255 characters");
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(r.p_mapping_id)) out.push("mapping_id does not match rate_mappings.mapping_id");
  if (r.p_mapping_fingerprint.length < 1 || r.p_mapping_fingerprint.length > 1000) out.push("mapping fingerprint is not 1–1000 characters");
  if (typeof r.p_mapping_spec !== "object" || r.p_mapping_spec === null || Array.isArray(r.p_mapping_spec)) out.push("mapping spec is not a JSON object");
  let blocked = false;
  for (const i of r.p_issues as unknown[]) {
    const x = i as { code?: unknown; severity?: unknown };
    if (typeof i !== "object" || i === null || typeof x.code !== "string" || !/^[A-Z][A-Z0-9_]{1,63}$/.test(x.code) || (x.severity !== "block" && x.severity !== "warn")) {
      out.push(`malformed issue ${JSON.stringify(i).slice(0, 120)}`);
    }
    if (x.severity === "block") blocked = true;
  }
  const isObject = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v);
  if (!isObject(r.p_reconciliation) || !isObject(r.p_diff)) out.push("reconciliation and diff must be JSON objects");
  if (!Array.isArray(r.p_tariffs) || r.p_tariffs.length > 50) out.push("tariffs must be an array of at most 50");
  if (!blocked && r.p_tariffs.length === 0) out.push("an import without a blocking issue must carry its tariffs");
  const ids = new Set<string>();
  for (const t of r.p_tariffs) {
    if (!/^[A-Za-z0-9._:-]{1,80}$/.test(t.id) || t.version.length < 1 || t.version.length > 60) out.push(`tariff '${t.id}' needs an id and a version`);
    if (t.tenant_id !== r.p_tenant_id) out.push(`tariff '${t.id}' belongs to another tenant (${t.tenant_id})`);
    if (ids.has(t.id)) out.push(`two tariffs share the id ${t.id}`);
    ids.add(t.id);
    if (!ISO_DATE.test(t.valid_from) || (t.valid_to !== undefined && !ISO_DATE.test(t.valid_to))) out.push(`tariff '${t.id}' validity is not YYYY-MM-DD`);
    if (t.valid_to === undefined && !r.p_issues.some((i) => i.code === "INGEST_UFN")) out.push(`tariff '${t.id}' has no valid_to and the import no INGEST_UFN`);
    if (t.lines.length === 0 || t.lines.some((l) => !MODES.has(l.mode))) out.push(`tariff '${t.id}' needs lines, each with a core tariff mode`);
  }
  return out;
}
