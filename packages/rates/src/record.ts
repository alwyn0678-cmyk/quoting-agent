import { createHash } from "node:crypto";
import { z } from "zod";
import { TariffModeSchema, loadTariff, type TariffWire } from "../../core/src/tariff/model.js";
import type { Issue } from "./codes.js";
import type { DiffReport } from "./diff.js";
import type { LineProvenance, ReconciliationRecord } from "./interpret.js";
import { mappingToJson, type MappingSpec } from "./mapping.js";
import type { RateFile } from "./read/index.js";
import { isOpenEnded, type ImportTariff } from "./tariff.js";
import type { ImportReport } from "./index.js";

/**
 * One import as the database stores it: the arguments of `create_rate_import` (migrations 0036, 0038, 0039), built
 * from an `ImportReport` — the CLI's `--upload` sends exactly this. What is stored is the report's own data,
 * unchanged: `issues` = the one complete issue list, `reconciliation` = the `{ tables, totals }` object, `tariffs`
 * = the candidate tariffs (open-ended under INGEST_UFN), each with its core `canonical_hash`, `diff` = the
 * `DiffReport`, `provenance` = every line's and charge's source cell and its included codes, and `diff_base` = the
 * active snapshots the diff was computed against (the database refuses a missing or stale base). The zod schemas
 * below are the stored jsonb shapes — the source of truth a reader of rate_imports (the dashboard) parses with;
 * `recordViolations` repeats the checks the RPC makes, so a record that passes here is one the database accepts.
 */

/** A stored candidate tariff: the tariff and loadTariff's content hash of it (null while it is open-ended: its end
 *  is the reviewer's, written at activation). */
export type RecordTariff = ImportTariff & { canonical_hash: string | null };

/** What the import's diff was computed against: the mapping's active snapshots by id and database content hash. */
export interface DiffBase {
  mapping_id: string;
  snapshots: { id: string; content_hash: string }[];
}

/** The tenant's active snapshots of one mapping (get_mapping_active_snapshots), each tariff loaded strictly. */
export interface ActiveSnapshots {
  mapping_id: string;
  snapshots: { id: string; tariff_id: string; version: string; content_hash: string; tariff: TariffWire }[];
}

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
  p_tariffs: RecordTariff[];
  p_diff: DiffReport;
  p_created_by: string;
  p_provenance: { lines: LineProvenance[] };
  p_diff_base: DiffBase;
}

const coreHash = (t: ImportTariff): string | null => {
  if (isOpenEnded(t)) return null;
  const loaded = loadTariff(t);
  return loaded.ok ? loaded.tariff.content_hash : null;
};

export function importRecord(
  report: ImportReport, file: RateFile, mapping: MappingSpec, meta: { tenantId: string; createdBy: string },
): ImportRecord {
  const foreign = report.result.tariffs.find((t) => t.tenant_id !== meta.tenantId);
  if (foreign) throw new Error(`tariff '${foreign.id}' was interpreted for tenant '${foreign.tenant_id}', not '${meta.tenantId}'`);
  if (report.mapping.id !== mapping.mapping || report.mapping.version !== mapping.version) {
    throw new Error("the report was made with another mapping");
  }
  if (!report.diff_base) {
    throw new Error("an import is stored only when it was diffed against the database's active snapshots of its mapping "
      + "(get_mapping_active_snapshots)");
  }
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
    p_tariffs: report.result.tariffs.map((t) => ({ ...t, canonical_hash: coreHash(t) })),
    p_diff: report.diff,
    p_created_by: meta.createdBy,
    p_provenance: { lines: report.result.lines },
    p_diff_base: {
      mapping_id: report.diff_base.mapping_id,
      snapshots: report.diff_base.snapshots.map(({ id, content_hash }) => ({ id, content_hash })),
    },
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
  tariff_id: z.string(), line_id: z.string(), valid_from: z.string(), valid_to: z.string().nullable(),
  amount: z.string(), source: z.string(),
}).strict();

const DiffKeySchema = z.object({
  mode: z.string(), carrier: z.string(), origin: z.string(), destination: z.string(),
  equipment: z.string(), charge: z.string(), price_kind: z.string(),
}).strict();

const DiffChangeSchema = z.object({
  field: z.string(), old: z.string().nullable(), new: z.string().nullable(), delta: z.string().nullable(), delta_pct: z.string().nullable(),
}).strict();

export const DiffReportSchema = z.object({
  rows: z.array(z.object({
    bucket: z.enum(["ADDED", "REMOVED", "CHANGED", "VALIDITY_ONLY"]),
    key: DiffKeySchema,
    key_text: z.string(),
    old: DiffSideSchema.nullable(),
    new: DiffSideSchema.nullable(),
    changes: z.array(DiffChangeSchema),
    max_abs_delta_pct: z.string().nullable(),
  }).strict()),
  counts: z.object({ ADDED: count, REMOVED: count, CHANGED: count, VALIDITY_ONLY: count, UNCHANGED: count }).strict(),
  coverage: z.array(z.object({
    mode: z.string(), carrier: z.string(), origin: z.string(), destination: z.string(),
    before: z.array(z.string()), after: z.array(z.string()),
    status: z.enum(["kept", "added", "dropped", "changed"]),
  }).strict()),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();

/** rate_imports.provenance: each line's receipt, its and each charge's source cell, the included ("incl.") codes, the
 *  validity cells (interpret.ts `LineProvenance`). */
export const ProvenanceRecordSchema = z.object({
  lines: z.array(z.object({
    line_id: z.string(), tariff_id: z.string(), source_ref: z.string(), cell: z.string(), charges: z.record(z.string(), z.string()),
    included: z.array(z.string()), validity: z.object({ from: z.string(), to: z.string() }).strict(),
  }).strict()),
}).strict();

// The schemas and the producer's types are one shape (a compile-time check, both ways; an issue's code is any
// UPPER_SNAKE code when read back, since a stored import may carry a code this version does not know).
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const _shapes: [
  Same<z.infer<typeof DiffReportSchema>, DiffReport>,
  Same<z.infer<typeof ReconciliationRecordSchema>, ReconciliationRecord>,
  Same<z.infer<typeof ProvenanceRecordSchema>, ImportRecord["p_provenance"]>,
  [Issue] extends [z.infer<typeof StoredIssueSchema>] ? true : false,
] = [true, true, true, true];
void _shapes;

/** A stored import's issues, reconciliation and diff read back (rate_imports jsonb), or why they do not parse. */
export function parseStoredImport(row: { issues: unknown; reconciliation: unknown; diff: unknown }):
  { ok: true; issues: StoredIssue[]; reconciliation: ReconciliationRecord; diff: DiffReport } | { ok: false; errors: string[] } {
  const parts = {
    issues: z.array(StoredIssueSchema).safeParse(row.issues),
    reconciliation: ReconciliationRecordSchema.safeParse(row.reconciliation),
    diff: DiffReportSchema.safeParse(row.diff),
  };
  const errors = Object.entries(parts)
    .flatMap(([k, r]) => (r.success ? [] : r.error.issues.slice(0, 5).map((i) => `${k}.${i.path.join(".")}: ${i.message}`)));
  if (errors.length > 0 || !parts.issues.success || !parts.reconciliation.success || !parts.diff.success) return { ok: false, errors };
  return { ok: true, issues: parts.issues.data, reconciliation: parts.reconciliation.data, diff: parts.diff.data };
}

const MODES = new Set<string>(TariffModeSchema.options);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SnapshotRowSchema = z.object({
  snapshot_id: z.string().regex(UUID), tariff_id: z.string(), version: z.string(), tariff: z.unknown(),
  content_hash: z.string().regex(SHA256), canonical_hash: z.string().regex(SHA256).nullable(),
  valid_from: z.string(), valid_to: z.string().nullable(),
});

/**
 * get_mapping_active_snapshots' rows (migration 0039) as the diff's base, failing closed: every row's tariff must
 * load strictly, be the tariff and version the row names, belong to the tenant, and — where the database holds it —
 * hash to its canonical_hash (what was stored is what is diffed against). Any refusal names its row; no base is
 * returned then, so nothing is diffed against a partial set.
 */
export function parseActiveSnapshots(rows: unknown, meta: { tenantId: string; mappingId: string }):
  { ok: true; active: ActiveSnapshots } | { ok: false; errors: string[] } {
  if (!Array.isArray(rows)) return { ok: false, errors: ["get_mapping_active_snapshots did not return an array"] };
  const errors: string[] = [];
  const snapshots: ActiveSnapshots["snapshots"] = [];
  rows.forEach((raw, i) => {
    const r = SnapshotRowSchema.safeParse(raw);
    if (!r.success) {
      errors.push(...r.error.issues.slice(0, 3).map((x) => `row ${i + 1}: ${x.path.join(".")} ${x.message}`));
      return;
    }
    const row = r.data;
    const loaded = loadTariff(row.tariff);
    if (!loaded.ok) {
      errors.push(`snapshot ${row.snapshot_id} does not load: ${loaded.errors.slice(0, 3).join("; ")}`);
      return;
    }
    const t = loaded.tariff;
    if (t.id !== row.tariff_id || t.version !== row.version) {
      errors.push(`snapshot ${row.snapshot_id} is tariff ${t.id}@${t.version}, not ${row.tariff_id}@${row.version}`);
    } else if (t.tenant_id !== meta.tenantId) {
      errors.push(`snapshot ${row.snapshot_id} belongs to tenant ${t.tenant_id}, not ${meta.tenantId}`);
    } else if (row.canonical_hash !== null && row.canonical_hash !== t.content_hash) {
      errors.push(`snapshot ${row.snapshot_id}: its tariff hashes to ${t.content_hash}, not its canonical_hash ${row.canonical_hash}`);
    } else {
      snapshots.push({
        id: row.snapshot_id, tariff_id: row.tariff_id, version: row.version, content_hash: row.content_hash,
        tariff: row.tariff as TariffWire,
      });
    }
  });
  return errors.length > 0 ? { ok: false, errors } : { ok: true, active: { mapping_id: meta.mappingId, snapshots } };
}

/** The checks `create_rate_import` (0036 §4, 0038, 0039) makes on its arguments, in order: what it would refuse, or []. */
export function recordViolations(r: ImportRecord): string[] {
  const out: string[] = [];
  if (!/^[0-9a-f]{64}$/.test(r.p_file_sha256)) out.push("file_sha256 is not 64 hex characters");
  if (r.p_file_name.length < 1 || r.p_file_name.length > 255) out.push("file_name is not 1–255 characters");
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(r.p_mapping_id)) out.push("mapping_id does not match rate_mappings.mapping_id");
  if (r.p_mapping_fingerprint.length < 1 || r.p_mapping_fingerprint.length > 1000) {
    out.push("mapping fingerprint is not 1–1000 characters");
  }
  if (typeof r.p_mapping_spec !== "object" || r.p_mapping_spec === null || Array.isArray(r.p_mapping_spec)) {
    out.push("mapping spec is not a JSON object");
  }
  let blocked = false;
  for (const i of r.p_issues as unknown[]) {
    const x = i as { code?: unknown; severity?: unknown };
    const code = typeof i === "object" && i !== null && typeof x.code === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(x.code);
    if (!code || (x.severity !== "block" && x.severity !== "warn")) {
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
    if (!/^[A-Za-z0-9._:-]{1,80}$/.test(t.id) || t.version.length < 1 || t.version.length > 60) {
      out.push(`tariff '${t.id}' needs an id and a version`);
    }
    if (t.tenant_id !== r.p_tenant_id) out.push(`tariff '${t.id}' belongs to another tenant (${t.tenant_id})`);
    if (ids.has(t.id)) out.push(`two tariffs share the id ${t.id}`);
    ids.add(t.id);
    if (!ISO_DATE.test(t.valid_from) || (t.valid_to !== undefined && !ISO_DATE.test(t.valid_to))) {
      out.push(`tariff '${t.id}' validity is not YYYY-MM-DD`);
    }
    if (t.valid_to === undefined && !r.p_issues.some((i) => i.code === "INGEST_UFN")) {
      out.push(`tariff '${t.id}' has no valid_to and the import no INGEST_UFN`);
    }
    if (t.lines.length === 0 || t.lines.some((l) => !MODES.has(l.mode))) {
      out.push(`tariff '${t.id}' needs lines, each with a core tariff mode`);
    }
    const { canonical_hash: hash, ...tariff } = t;
    if (hash !== coreHash(tariff)) out.push(`tariff '${t.id}' canonical_hash is not its loadTariff content hash`);
  }
  const base = r.p_diff_base;
  if (base.mapping_id !== r.p_mapping_id) out.push(`the diff base is for mapping ${base.mapping_id}, not ${r.p_mapping_id}`);
  for (const s of base.snapshots) {
    if (!UUID.test(s.id) || !SHA256.test(s.content_hash)) {
      out.push(`diff base snapshot ${JSON.stringify(s).slice(0, 120)} needs a uuid id and a sha256 content_hash`);
    }
  }
  const lines = new Set(r.p_tariffs.flatMap((t) => t.lines.map((l) => `${t.id}\u0000${l.id}`)));
  const named = new Set<string>();
  for (const p of r.p_provenance.lines) {
    const key = `${p.tariff_id}\u0000${p.line_id}`;
    if (!lines.has(key)) out.push(`provenance line ${p.line_id} of tariff ${p.tariff_id} names no line of the import`);
    else if (named.has(key)) out.push(`provenance names line ${p.line_id} of tariff ${p.tariff_id} more than once`);
    named.add(key);
  }
  return out;
}
