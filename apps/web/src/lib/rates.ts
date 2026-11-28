/**
 * Rates page data (P2a C3): the caller's rate imports, one import's report, and the tariff snapshots in
 * effect. Every read goes through the signed-in user's session, so RLS (migration 0036) scopes it to
 * their tenant — there is no tenant filter here and no service key in the web app. Activation and
 * rejection are the reviewer RPCs activate_rate_import / reject_rate_import; the database is the
 * authority on every rule, and the checks here only explain a refusal before it happens.
 *
 * The jsonb this reads is untrusted until parsed (same discipline as dashboard.ts' quote snapshots):
 *   issues          [{ code, severity: "block" | "warn", message?, cell? }] — packages/rates Issue
 *   diff            { rows, counts, coverage } — packages/rates DiffReport (diff.ts)
 *   reconciliation  { tables: TableReconciliation[] } (packages/rates interpret.ts) or the totals
 *                   { source_rows, mapped, skipped, rejected, lines? }
 * Hand-checked mirrors, because apps/web builds standalone with no cross-package runtime import; the
 * tests feed them packages/rates' real output. A diff or issue list that does not parse is shown as
 * unreadable and cannot be activated (fail closed). Untrusted strings (file names, cell text, issue
 * messages, a rejection reason) are rendered as React text only.
 */

import { issueLabel } from "./format";
import { cursorOf, parseCursor, type RequestsQuery, type RequestsReader } from "./dashboard";
import type { RpcCaller } from "./approve";

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isStr = (x: unknown): x is string => typeof x === "string";
const isCount = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x) && x >= 0;
const strOrNull = (x: unknown): string | null => (isStr(x) ? x : null);

// ── status chips ────────────────────────────────────────────────────────────────────────────────
export interface Chip {
  cls: string;
  text: string;
}
const IMPORT_STATUS: Record<string, Chip> = {
  draft: { cls: "recv", text: "Draft" },
  blocked: { cls: "err", text: "Blocked" },
  ready: { cls: "await", text: "Ready" },
  activated: { cls: "sent", text: "Activated" },
  superseded: { cls: "arch", text: "Superseded" },
  rejected: { cls: "esc", text: "Rejected" },
};
const SNAPSHOT_STATUS: Record<string, Chip> = {
  active: { cls: "sent", text: "Active" },
  superseded: { cls: "arch", text: "Superseded" },
};
const chipOf = (table: Record<string, Chip>, status: string): Chip =>
  Object.hasOwn(table, status) ? table[status]! : { cls: "recv", text: status.replace(/_/g, " ") };
export const importChip = (status: string): Chip => chipOf(IMPORT_STATUS, status);
export const snapshotChip = (status: string): Chip => chipOf(SNAPSHOT_STATUS, status);

// ── issues ──────────────────────────────────────────────────────────────────────────────────────
export interface IssueItem {
  message: string | null;
  /** The source cell, "Sheet!B7", when the issue has one. */
  cell: string | null;
}
export interface IssueGroup {
  code: string;
  label: string;
  items: IssueItem[];
}

/** Issues grouped by code in order of first appearance. Severity exactly "warn" is a warning; anything
 *  else blocks (the database's own rule — fail closed, ASSUMPTIONS N1). null when the list is unreadable. */
function parseIssues(x: unknown): { blocking: IssueGroup[]; warnings: IssueGroup[] } | null {
  if (!Array.isArray(x)) return null;
  const groups = { blocking: new Map<string, IssueGroup>(), warnings: new Map<string, IssueGroup>() };
  for (const i of x) {
    if (!isObj(i) || !isStr(i.code) || i.code.length === 0) return null;
    const into = i.severity === "warn" ? groups.warnings : groups.blocking;
    const g = into.get(i.code) ?? { code: i.code, label: issueLabel(i.code), items: [] };
    g.items.push({ message: strOrNull(i.message), cell: strOrNull(i.cell) });
    into.set(i.code, g);
  }
  return { blocking: [...groups.blocking.values()], warnings: [...groups.warnings.values()] };
}

// ── exact decimal strings (Δ, Δ%) ───────────────────────────────────────────────────────────────
const DEC_RE = /^-?\d+(\.\d+)?$/;
const isDecOrNull = (x: unknown): x is string | null => x === null || (isStr(x) && DEC_RE.test(x));
const absDec = (s: string): string => s.replace(/^-/, "");

/** Compare two non-negative decimal strings exactly (no floats: amounts can exceed double precision). */
function cmpDec(a: string, b: string): number {
  const [ai = "", af = ""] = a.split(".");
  const [bi = "", bf = ""] = b.split(".");
  const ia = ai.replace(/^0+(?=\d)/, "");
  const ib = bi.replace(/^0+(?=\d)/, "");
  if (ia.length !== ib.length) return ia.length - ib.length;
  if (ia !== ib) return ia < ib ? -1 : 1;
  const n = Math.max(af.length, bf.length);
  const [fa, fb] = [af.padEnd(n, "0"), bf.padEnd(n, "0")];
  return fa === fb ? 0 : fa < fb ? -1 : 1;
}

// ── diff (packages/rates DiffReport) ────────────────────────────────────────────────────────────
export type DiffBucket = "ADDED" | "REMOVED" | "CHANGED" | "VALIDITY_ONLY";
export type DiffCounts = Record<DiffBucket | "UNCHANGED", number>;
const BUCKETS: readonly DiffBucket[] = ["ADDED", "REMOVED", "CHANGED", "VALIDITY_ONLY"];
const BUCKET_ORDER: Record<DiffBucket, number> = { CHANGED: 0, ADDED: 1, REMOVED: 2, VALIDITY_ONLY: 3 };

export interface DiffSideView {
  amount: string;
  valid_from: string;
  /** null: open-ended — an INGEST_UFN tariff has no end until the reviewer gives one. */
  valid_to: string | null;
  /** The new side's sheet cell; the old side's line receipt. */
  source: string;
}
export interface DiffChangeView {
  field: string;
  old: string | null;
  new: string | null;
  delta: string | null;
  delta_pct: string | null;
}
export interface DiffRowView {
  bucket: DiffBucket;
  key_text: string;
  old: DiffSideView | null;
  new: DiffSideView | null;
  changes: DiffChangeView[];
  /** The largest |Δ%| of the row's changes, recomputed here (the sort key); null when none. */
  max_abs_delta_pct: string | null;
}
export interface CoverageView {
  mode: string;
  carrier: string;
  origin: string;
  destination: string;
  before: string[];
  after: string[];
  status: "kept" | "added" | "dropped" | "changed";
}
export interface DiffView {
  rows: DiffRowView[];
  counts: DiffCounts;
  coverage: CoverageView[];
}

export function parseDiffCounts(x: unknown): DiffCounts | null {
  if (!isObj(x)) return null;
  const { ADDED, REMOVED, CHANGED, VALIDITY_ONLY, UNCHANGED } = x;
  if (![ADDED, REMOVED, CHANGED, VALIDITY_ONLY, UNCHANGED].every(isCount)) return null;
  return { ADDED, REMOVED, CHANGED, VALIDITY_ONLY, UNCHANGED } as DiffCounts;
}

function parseSide(x: unknown): DiffSideView | null | undefined {
  if (x === null) return null;
  if (!isObj(x)) return undefined;
  const validTo = x.valid_to ?? null; // absent on an open-ended (UFN) tariff's side
  if (!isStr(x.amount) || !isStr(x.valid_from) || !(validTo === null || isStr(validTo)) || !isStr(x.source)) return undefined;
  return { amount: x.amount, valid_from: x.valid_from, valid_to: validTo, source: x.source };
}

function parseChange(x: unknown): DiffChangeView | null {
  if (!isObj(x) || !isStr(x.field)) return null;
  const { old, delta, delta_pct } = x;
  const next = x.new;
  if (!(old === null || isStr(old)) || !(next === null || isStr(next)) || !isDecOrNull(delta) || !isDecOrNull(delta_pct)) return null;
  return { field: x.field, old, new: next, delta, delta_pct };
}

function parseRow(x: unknown): DiffRowView | null {
  if (!isObj(x) || !isStr(x.key_text) || !BUCKETS.includes(x.bucket as DiffBucket) || !Array.isArray(x.changes)) return null;
  const [old, next] = [parseSide(x.old ?? null), parseSide(x.new ?? null)];
  if (old === undefined || next === undefined) return null;
  const changes: DiffChangeView[] = [];
  for (const c of x.changes) {
    const v = parseChange(c);
    if (!v) return null;
    changes.push(v);
  }
  const pcts = changes.flatMap((c) => (c.delta_pct === null ? [] : [absDec(c.delta_pct)]));
  const max_abs_delta_pct = pcts.length === 0 ? null : pcts.reduce((m, p) => (cmpDec(p, m) > 0 ? p : m));
  return { bucket: x.bucket as DiffBucket, key_text: x.key_text, old, new: next, changes, max_abs_delta_pct };
}

const COVERAGE_STATUS = new Set(["kept", "added", "dropped", "changed"]);
function parseCoverage(x: unknown): CoverageView | null {
  if (!isObj(x)) return null;
  const { mode, carrier, origin, destination, before, after, status } = x;
  if (![mode, carrier, origin, destination].every(isStr) || !COVERAGE_STATUS.has(status as string)) return null;
  if (!Array.isArray(before) || !before.every(isStr) || !Array.isArray(after) || !after.every(isStr)) return null;
  return { mode, carrier, origin, destination, before, after, status } as CoverageView;
}

/** Largest |Δ%| first (exact), rows without one last; then CHANGED, ADDED, REMOVED, VALIDITY_ONLY; then key. */
function byMovement(a: DiffRowView, b: DiffRowView): number {
  const [pa, pb] = [a.max_abs_delta_pct, b.max_abs_delta_pct];
  if (pa !== null && pb !== null && cmpDec(pa, pb) !== 0) return cmpDec(pb, pa);
  if ((pa === null) !== (pb === null)) return pa === null ? 1 : -1;
  return BUCKET_ORDER[a.bucket] - BUCKET_ORDER[b.bucket] || (a.key_text < b.key_text ? -1 : a.key_text > b.key_text ? 1 : 0);
}

function parseDiff(x: unknown): DiffView | null {
  if (!isObj(x) || !Array.isArray(x.rows) || !Array.isArray(x.coverage)) return null;
  const counts = parseDiffCounts(x.counts);
  if (!counts) return null;
  const rows: DiffRowView[] = [];
  for (const r of x.rows) {
    const v = parseRow(r);
    if (!v) return null;
    rows.push(v);
  }
  const coverage: CoverageView[] = [];
  for (const c of x.coverage) {
    const v = parseCoverage(c);
    if (!v) return null;
    coverage.push(v);
  }
  return { rows: rows.sort(byMovement), counts, coverage };
}

// ── reconciliation ──────────────────────────────────────────────────────────────────────────────
export interface TableReconciliationView {
  sheet: string;
  table: number;
  data_rows: number;
  mapped: number;
  skipped: number;
  rejected: number;
  lines: number;
  skipped_by_reason: [string, number][];
  rejected_by_code: [string, number][];
  balanced: boolean;
}
export interface ReconciliationView {
  source_rows: number;
  mapped: number;
  skipped: number;
  rejected: number;
  /** Rate lines produced; null when the stored totals do not say. */
  lines: number | null;
  /** mapped + skipped + rejected = source rows (and, per table, the interpreter's own check). */
  balanced: boolean;
  tables: TableReconciliationView[];
}

function tally(x: unknown): [string, number][] | null {
  if (x === undefined) return [];
  if (!isObj(x)) return null;
  const entries = Object.entries(x);
  return entries.every(([, n]) => isCount(n)) ? (entries as [string, number][]) : null;
}

function parseTable(x: unknown): TableReconciliationView | null {
  if (!isObj(x) || !isStr(x.sheet) || !isCount(x.table)) return null;
  const { data_rows, mapped, skipped, rejected, lines } = x;
  if (![data_rows, mapped, skipped, rejected, lines].every(isCount)) return null;
  const [byReason, byCode] = [tally(x.skipped_by_reason), tally(x.rejected_by_code)];
  if (!byReason || !byCode || (x.balanced !== undefined && typeof x.balanced !== "boolean")) return null;
  const adds = (mapped as number) + (skipped as number) + (rejected as number) === data_rows;
  return {
    sheet: x.sheet, table: x.table, data_rows, mapped, skipped, rejected, lines,
    skipped_by_reason: byReason, rejected_by_code: byCode, balanced: adds && x.balanced !== false,
  } as TableReconciliationView;
}

function parseReconciliation(x: unknown): ReconciliationView | null {
  if (!isObj(x)) return null;
  if (Array.isArray(x.tables)) {
    const tables: TableReconciliationView[] = [];
    for (const t of x.tables) {
      const v = parseTable(t);
      if (!v) return null;
      tables.push(v);
    }
    const sum = (k: "data_rows" | "mapped" | "skipped" | "rejected" | "lines") => tables.reduce((n, t) => n + t[k], 0);
    return {
      source_rows: sum("data_rows"), mapped: sum("mapped"), skipped: sum("skipped"), rejected: sum("rejected"),
      lines: sum("lines"), balanced: tables.every((t) => t.balanced), tables,
    };
  }
  const source_rows = x.source_rows ?? x.data_rows;
  const { mapped, skipped, rejected } = x;
  if (![source_rows, mapped, skipped, rejected].every(isCount) || !(x.lines === undefined || isCount(x.lines))) return null;
  const [s, m, k, r] = [source_rows, mapped, skipped, rejected] as number[];
  return { source_rows: s!, mapped: m!, skipped: k!, rejected: r!, lines: (x.lines as number | undefined) ?? null, balanced: m! + k! + r! === s!, tables: [] };
}

// ── the import's tariffs (computed column import_tariff_heads, migration 0037) ──────────────────
export interface TariffHead {
  id: string;
  version: string;
  valid_from: string;
  /** null: the sheet states no end (INGEST_UFN) — the reviewer supplies one at activation. */
  valid_to: string | null;
  modes: string[];
  lines: number;
}
function parseHeads(x: unknown): TariffHead[] | null {
  if (!Array.isArray(x)) return null;
  const out: TariffHead[] = [];
  for (const h of x) {
    if (!isObj(h) || !isStr(h.id) || !isStr(h.version) || !isStr(h.valid_from) || !(h.valid_to === null || isStr(h.valid_to))) return null;
    if (!Array.isArray(h.modes) || !h.modes.every(isStr) || !isCount(h.lines)) return null;
    out.push({ id: h.id, version: h.version, valid_from: h.valid_from, valid_to: h.valid_to, modes: h.modes, lines: h.lines });
  }
  return out;
}

// ── the import view ─────────────────────────────────────────────────────────────────────────────
/** A rate_imports row as the detail page selects it (jsonb untrusted until parsed). */
export interface RawImportRow {
  id: string;
  status: string;
  file_name: string;
  file_sha256: string;
  mapping_id: string;
  mapping_version: number;
  created_at: string;
  created_by: string;
  issues: unknown;
  reconciliation: unknown;
  diff: unknown;
  diff_hash: string;
  import_tariff_heads: unknown;
  acknowledged_warning_codes: string[] | null;
  reviewer_valid_to: string | null;
  activated_by_email: string | null;
  activated_at: string | null;
  rejected_by_email: string | null;
  rejected_at: string | null;
  rejection_reason: string | null;
  superseded_at: string | null;
}

/** What the activation rule needs — computed on the server, handed to the browser's Activate panel,
 *  and recomputed from a fresh read by the server action. */
export interface ActivationFacts {
  import_id: string;
  status: string;
  /** Distinct codes of the issues that block (severity not "warn"), sorted. */
  blocking_codes: string[];
  /** Distinct warning codes, sorted — what activate_rate_import requires acknowledged. */
  warning_codes: string[];
  valid_froms: string[];
  tariff_count: number;
  issues_readable: boolean;
  diff_readable: boolean;
  tariffs_readable: boolean;
}

export interface ImportView {
  id: string;
  status: string;
  chip: Chip;
  file_name: string;
  file_sha256: string;
  mapping_id: string;
  mapping_version: number;
  created_at: string;
  created_by: string;
  blocking: IssueGroup[];
  warnings: IssueGroup[];
  reconciliation: ReconciliationView | null;
  diff: DiffView | null;
  diff_hash: string;
  tariffs: TariffHead[] | null;
  activation: { by: string | null; at: string; acknowledged: string[]; reviewer_valid_to: string | null } | null;
  rejection: { by: string | null; at: string; reason: string | null } | null;
  superseded_at: string | null;
  facts: ActivationFacts;
}

const distinctSorted = (xs: string[]): string[] => [...new Set(xs)].sort();

/** Pure: a rate_imports row → the report the reviewer reads before activating. */
export function buildImportView(row: RawImportRow): ImportView {
  const issues = parseIssues(row.issues);
  const diff = parseDiff(row.diff);
  const tariffs = parseHeads(row.import_tariff_heads);
  const blocking = issues?.blocking ?? [];
  const warnings = issues?.warnings ?? [];
  return {
    id: row.id,
    status: row.status,
    chip: importChip(row.status),
    file_name: row.file_name,
    file_sha256: row.file_sha256,
    mapping_id: row.mapping_id,
    mapping_version: row.mapping_version,
    created_at: row.created_at,
    created_by: row.created_by,
    blocking,
    warnings,
    reconciliation: parseReconciliation(row.reconciliation),
    diff,
    diff_hash: row.diff_hash,
    tariffs,
    activation: row.activated_at
      ? { by: row.activated_by_email, at: row.activated_at, acknowledged: row.acknowledged_warning_codes ?? [], reviewer_valid_to: row.reviewer_valid_to }
      : null,
    rejection: row.rejected_at ? { by: row.rejected_by_email, at: row.rejected_at, reason: row.rejection_reason } : null,
    superseded_at: row.superseded_at,
    facts: {
      import_id: row.id,
      status: row.status,
      blocking_codes: distinctSorted(blocking.map((g) => g.code)),
      warning_codes: distinctSorted(warnings.map((g) => g.code)),
      valid_froms: (tariffs ?? []).map((t) => t.valid_from),
      tariff_count: tariffs?.length ?? 0,
      issues_readable: issues !== null,
      diff_readable: diff !== null,
      tariffs_readable: tariffs !== null,
    },
  };
}

// ── the reviewer's end date (INGEST_UFN) ────────────────────────────────────────────────────────
/** activate_rate_import's span for a reviewer's end date: at most this many days after each tariff's
 *  valid_from (INVENTED — research O2, ASSUMPTIONS N2; mirrors packages/rates MAX_REVIEWER_SPAN_DAYS). */
export const MAX_REVIEWER_SPAN_DAYS = 400;
const DAY_MS = 86_400_000;

function isIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
const addDays = (iso: string, days: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** The end dates every tariff of the import accepts: from the latest valid_from to the earliest
 *  valid_from + 400 days. null without readable start dates. (Since 0038 the RPC fills only open-ended
 *  tariffs and lines and bounds the date by those, so this window is at least as strict as its own.) */
export function reviewerValidToBounds(validFroms: readonly string[]): { min: string; max: string } | null {
  if (validFroms.length === 0 || !validFroms.every(isIsoDate)) return null;
  const sorted = [...validFroms].sort();
  return { min: sorted.at(-1)!, max: addDays(sorted[0]!, MAX_REVIEWER_SPAN_DAYS) };
}

/** Why a reviewer's end date would be refused for tariffs starting on `validFroms`, or null when it fits. */
export function checkReviewerValidTo(validFroms: readonly string[], validTo: string): string | null {
  if (!isIsoDate(validTo)) return "The end date must be a calendar date (YYYY-MM-DD).";
  const b = reviewerValidToBounds(validFroms);
  if (!b) return "The import's tariffs state no readable start date, so no end date can be checked — re-run the import.";
  if (b.min > b.max) return `Its tariffs start more than ${MAX_REVIEWER_SPAN_DAYS} days apart, so no end date fits all of them — split the import.`;
  if (validTo < b.min) return `The end date ${validTo} is before the tariff starts (${b.min}).`;
  if (validTo > b.max) return `The end date ${validTo} is too late: at most ${MAX_REVIEWER_SPAN_DAYS} days after the start, so ${b.max} at the latest.`;
  return null;
}

/** The Activate panel's note under the end date: what activate_rate_import does with it (migration 0038,
 *  ASSUMPTIONS N14) — it fills only what is open-ended. */
export function endDateNote(bounds: { min: string; max: string }): string {
  return `Between ${bounds.min} and ${bounds.max} — at most ${MAX_REVIEWER_SPAN_DAYS} days after the start. It is stored as yours and fills only the open-ended end dates — each tariff and each line that states none; an end the sheet states is kept.`;
}

/** The Activate panel's note beside the button: what an activation supersedes (migrations 0038–0039,
 *  ASSUMPTIONS N15) — the mapping's whole active set, which the preview above lists (relatedSnapshots). */
export function supersessionNote(mappingId: string): string {
  return `Activating retires every active snapshot listed above — the whole active set of mapping ${mappingId}, and any other with one of this import's tariff ids: one with the same tariff id from that tariff's start date, every other one from this import's earliest start.`;
}

// ── the activation rule ─────────────────────────────────────────────────────────────────────────
export interface ActivationRequest {
  importId: string;
  /** Exactly the import's warning codes (never more: a forged code is not sent). */
  codes: string[];
  /** The reviewer's end date — only when INGEST_UFN is the import's one blocker. */
  validTo: string | null;
}
export interface ActivationState {
  allowed: boolean;
  /** What stands in the way, in plain English; [] when allowed. */
  reasons: string[];
  needs_end_date: boolean;
  end_date_bounds: { min: string; max: string } | null;
  request: ActivationRequest | null;
}

const NOT_ACTIVATABLE: Record<string, string> = {
  draft: "This import is still a draft — it cannot be activated yet.",
  activated: "This import is already activated.",
  superseded: "This import was activated and has since been superseded.",
  rejected: "This import was rejected.",
};

/**
 * Whether the reviewer may activate, given the import's facts, the warning codes they ticked and the end
 * date they typed. The browser uses it to enable the button; the server action re-runs it on a fresh
 * read before calling activate_rate_import, which enforces the same rules (migration 0036).
 */
export function activationState(facts: ActivationFacts, acknowledged: readonly string[], validTo: string | null): ActivationState {
  const reasons: string[] = [];
  const ufn = facts.blocking_codes.includes("INGEST_UFN");
  const otherBlocking = facts.blocking_codes.filter((c) => c !== "INGEST_UFN");
  if (facts.status !== "ready" && facts.status !== "blocked") {
    reasons.push(NOT_ACTIVATABLE[facts.status] ?? `This import is ${facts.status} — it cannot be activated.`);
  }
  if (!facts.issues_readable) reasons.push("Its issues could not be read — re-run the import.");
  if (otherBlocking.length > 0) {
    const n = otherBlocking.length;
    reasons.push(`Resolve the blocking issues above (${n} kind${n === 1 ? "" : "s"}) — fix the sheet or the mapping and re-run the import.`);
  }
  if (!facts.tariffs_readable) reasons.push("Its tariffs could not be read — re-run the import.");
  else if (facts.tariff_count === 0) reasons.push("It carries no tariffs, so there is nothing to activate.");
  if (!facts.diff_readable) reasons.push("Its diff could not be read, so there is nothing to review — re-run the import.");
  let endDate: string | null = null;
  // the end date resolves INGEST_UFN only once it is the import's one blocker (the panel shows the field then)
  if (ufn && otherBlocking.length === 0) {
    const why = validTo ? checkReviewerValidTo(facts.valid_froms, validTo) : "Enter the end date for its open-ended (until further notice) validity.";
    if (why) reasons.push(why);
    else endDate = validTo;
  }
  const left = facts.warning_codes.filter((c) => !acknowledged.includes(c)).length;
  if (left > 0) reasons.push(`Acknowledge each warning — ${left} warning${left === 1 ? "" : "s"} left.`);
  const allowed = reasons.length === 0;
  return {
    allowed,
    reasons,
    needs_end_date: ufn,
    end_date_bounds: ufn ? reviewerValidToBounds(facts.valid_froms) : null,
    request: allowed ? { importId: facts.import_id, codes: [...facts.warning_codes], validTo: endDate } : null,
  };
}

// ── reads (RLS-scoped through the caller's session) ─────────────────────────────────────────────
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** tariff_snapshots.tariff_id's own check (migration 0036): only such ids are put into a filter. */
const TARIFF_ID_RE = /^[A-Za-z0-9._:-]{1,80}$/;

/** Imports per list page — keyset-paged like the request lists (review R2 #9). */
export const IMPORT_PAGE_SIZE = 50;

/** The list reads the database's issue counts (computed columns, migration 0037) and only the diff's
 *  counts — never the issues, tariffs or diff bodies, which can be large. */
const LIST_COLUMNS =
  "id, status, file_name, mapping_id, mapping_version, created_at, import_blocking_count, import_warning_count, diff_counts:diff->counts";

export interface ImportListItem {
  id: string;
  status: string;
  chip: Chip;
  file_name: string;
  mapping_id: string;
  mapping_version: number;
  created_at: string;
  blocking: number | null;
  warnings: number | null;
  /** null when the stored diff has no readable counts. */
  diff: DiffCounts | null;
}
interface RawImportListRow {
  id: string;
  status: string;
  file_name: string;
  mapping_id: string;
  mapping_version: number;
  created_at: string;
  import_blocking_count: number | null;
  import_warning_count: number | null;
  diff_counts: unknown;
}
const buildListItem = (r: RawImportListRow): ImportListItem => ({
  id: r.id,
  status: r.status,
  chip: importChip(r.status),
  file_name: r.file_name,
  mapping_id: r.mapping_id,
  mapping_version: r.mapping_version,
  created_at: r.created_at,
  blocking: isCount(r.import_blocking_count) ? r.import_blocking_count : null,
  warnings: isCount(r.import_warning_count) ? r.import_warning_count : null,
  diff: parseDiffCounts(r.diff_counts),
});

/** The diff counts in words, e.g. "2 changed · 1 added · 1 removed"; "—" when unreadable. */
export function diffSummary(c: DiffCounts | null): string {
  if (!c) return "—";
  const parts = ([["CHANGED", "changed"], ["ADDED", "added"], ["REMOVED", "removed"], ["VALIDITY_ONLY", "validity only"]] as const)
    .filter(([k]) => c[k] > 0)
    .map(([k, word]) => `${c[k]} ${word}`);
  if (parts.length === 0) parts.push("no changes");
  if (c.UNCHANGED > 0) parts.push(`${c.UNCHANGED} unchanged`);
  return parts.join(" · ");
}

export interface ImportPage {
  items: ImportListItem[];
  page: number;
  hasMore: boolean;
  older: string | null;
  newer: string | null;
}

/** One page of the caller's imports, newest first, by keyset on (created_at, id) — the same paging as
 *  dashboard.ts listRequestsForTenant: `after` reads older, `before` newer; one probe row says "more". */
export async function listRateImports(
  client: RequestsReader,
  opts: { page?: number; after?: string; before?: string } = {},
): Promise<ImportPage> {
  let page = Math.max(0, Math.trunc(opts.page ?? 0));
  const after = parseCursor(opts.after);
  const before = after ? null : parseCursor(opts.before);
  let q = client.from("rate_imports").select(LIST_COLUMNS);
  if (after) q = q.or(`created_at.lt."${after.ts}",and(created_at.eq."${after.ts}",id.lt."${after.id}")`);
  if (before) q = q.or(`created_at.gt."${before.ts}",and(created_at.eq."${before.ts}",id.gt."${before.id}")`);
  const ascending = before !== null;
  const { data, error } = await q.order("created_at", { ascending }).order("id", { ascending }).range(0, IMPORT_PAGE_SIZE);
  if (error) throw error;
  const rows = data as unknown as RawImportListRow[];
  const more = rows.length > IMPORT_PAGE_SIZE;
  const pageRows = rows.slice(0, IMPORT_PAGE_SIZE);
  if (ascending) pageRows.reverse();
  const items = pageRows.map(buildListItem);
  const [first, last] = [items[0], items.at(-1)];
  if (before) {
    if (!more) page = 0;
    return { items, page, hasMore: last !== undefined, older: last ? cursorOf(last) : null, newer: more && first ? cursorOf(first) : null };
  }
  return { items, page, hasMore: more, older: more && last ? cursorOf(last) : null, newer: after && first ? cursorOf(first) : null };
}

const DETAIL_COLUMNS =
  "id, status, file_name, file_sha256, mapping_id, mapping_version, created_at, created_by, issues, reconciliation, diff, diff_hash, " +
  "import_tariff_heads, acknowledged_warning_codes, reviewer_valid_to, activated_by_email, activated_at, rejected_by_email, rejected_at, " +
  "rejection_reason, superseded_at";

/** One import of the caller's tenant (RLS), or null when it is not visible; a non-uuid is never queried.
 *  Its tariffs come as the database's heads (import_tariff_heads, 0037), never the full tariff jsonb. */
export async function getRateImport(client: RequestsReader, id: string): Promise<ImportView | null> {
  if (!UUID_RE.test(id)) return null;
  const { data, error } = await client.from("rate_imports").select(DETAIL_COLUMNS).filter("id", "eq", id).range(0, 0);
  if (error) throw error;
  const row = (data as unknown as RawImportRow[])[0];
  return row ? buildImportView(row) : null;
}

// ── snapshots ───────────────────────────────────────────────────────────────────────────────────
/** Never the tariff jsonb itself — only what the reviewer reads about a snapshot. */
const SNAPSHOT_COLUMNS =
  "id, import_id, tariff_id, version, modes, content_hash, valid_from, valid_to, status, activated_by_email, activated_at, superseded_from, superseded_by_import";

export interface SnapshotView {
  id: string;
  import_id: string;
  tariff_id: string;
  version: string;
  modes: string[];
  content_hash: string;
  valid_from: string;
  valid_to: string;
  status: string;
  chip: Chip;
  activated_by_email: string | null;
  activated_at: string;
  superseded_from: string | null;
  superseded_by_import: string | null;
}
type RawSnapshot = Omit<SnapshotView, "chip">;
const buildSnapshot = (s: RawSnapshot): SnapshotView => ({ ...s, modes: Array.isArray(s.modes) ? s.modes : [], chip: snapshotChip(s.status) });

/** One tariff of the import with the snapshot it touches: before activation, the active snapshot of the same
 *  tariff id it would supersede; after, the one it superseded and the one it wrote. */
export interface TariffRowView {
  head: TariffHead;
  replaces: SnapshotView | null;
  snapshot: SnapshotView | null;
}

/**
 * Everything an activation supersedes (activate_rate_import, migration 0038): every active snapshot of the
 * tenant with one of the import's tariff ids — `rows[].replaces`, from that tariff's new valid_from — and every
 * other active snapshot that came from an import of the same mapping id, any version: the supplier's previous
 * sheet, whose tariffs this sheet no longer has — `retired`, from the import's earliest valid_from. After
 * activation, the same split of the snapshots it did supersede.
 */
export interface Supersession {
  rows: TariffRowView[];
  retired: SnapshotView[];
  /** Before activation: the date a retired snapshot would stop (the import's earliest valid_from). */
  retiredFrom: string | null;
  /** More than the page reads (MAPPING_IMPORT_LIMIT imports, SNAPSHOT_LIMIT snapshots): the lists are incomplete. */
  truncated: boolean;
}

const PENDING = new Set(["draft", "blocked", "ready"]);
/** The mapping's activated imports the preview reads — activation leaves one per mapping (0038); past this many
 *  the preview says it is incomplete. */
export const MAPPING_IMPORT_LIMIT = 50;

export async function relatedSnapshots(client: RequestsReader, view: ImportView): Promise<Supersession> {
  const heads = view.tariffs ?? [];
  const headIds = new Set(heads.map((h) => h.id));
  const ids = [...headIds].filter((id) => TARIFF_ID_RE.test(id));
  const pending = PENDING.has(view.status);
  const build = (snaps: SnapshotView[], truncated: boolean): Supersession => {
    // before activation an active snapshot would be superseded; after, the ones this import superseded
    const superseded = (s: SnapshotView) => (pending ? s.status === "active" : s.superseded_by_import === view.id);
    const find = (h: TariffHead, pred: (s: SnapshotView) => boolean) => snaps.find((s) => s.tariff_id === h.id && pred(s)) ?? null;
    return {
      rows: heads.map((head) => ({
        head, replaces: find(head, superseded), snapshot: pending ? null : find(head, (s) => s.import_id === view.id),
      })),
      retired: snaps.filter((s) => superseded(s) && !headIds.has(s.tariff_id))
        .sort((a, b) => (a.tariff_id < b.tariff_id ? -1 : a.tariff_id > b.tariff_id ? 1 : 0)),
      retiredFrom: pending && heads.length > 0 ? heads.map((h) => h.valid_from).sort()[0]! : null,
      truncated,
    };
  };
  if (ids.length === 0 || !(pending || view.activation)) return build([], false);
  const read = async (q: RequestsQuery): Promise<Supersession> => {
    const { data, error } = await q.range(0, SNAPSHOT_LIMIT);
    if (error) throw error;
    const all = (data as unknown as RawSnapshot[]).map(buildSnapshot);
    return build(all.slice(0, SNAPSHOT_LIMIT), all.length > SNAPSHOT_LIMIT);
  };
  const snapshots = () => client.from("tariff_snapshots").select(SNAPSHOT_COLUMNS);
  if (!pending) return read(snapshots().or(`import_id.eq.${view.id},superseded_by_import.eq.${view.id}`));
  // the mapping's imports that can hold an active snapshot: activation marks an import superseded once none of
  // its snapshots is active, so only an 'activated' one can
  const imports = await client.from("rate_imports").select("id")
    .filter("mapping_id", "eq", view.mapping_id).filter("status", "eq", "activated").range(0, MAPPING_IMPORT_LIMIT);
  if (imports.error) throw imports.error;
  const rows = imports.data as { id: unknown }[];
  const importIds = rows.slice(0, MAPPING_IMPORT_LIMIT).map((r) => r.id).filter((id): id is string => isStr(id) && UUID_RE.test(id));
  const or = [`tariff_id.in.(${ids.map((id) => `"${id}"`).join(",")})`];
  if (importIds.length > 0) or.push(`import_id.in.(${importIds.join(",")})`);
  const r = await read(snapshots().filter("status", "eq", "active").or(or.join(",")));
  return { ...r, truncated: r.truncated || rows.length > MAPPING_IMPORT_LIMIT };
}

/** The snapshots view reads at most this many (active first, then newest); it says when there are more. */
export const SNAPSHOT_LIMIT = 500;
/** The core tariff modes in display order (migration 0036 tariff_snapshots_modes). */
const MODE_ORDER = ["FCL", "LCL", "AIR", "LTL", "FTL", "RAIL", "BARGE"];

export interface SnapshotGroups {
  groups: { mode: string; snapshots: SnapshotView[] }[];
  truncated: boolean;
}

/** Active and superseded snapshots per mode (a multi-mode tariff appears under each of its modes). */
export async function listSnapshots(client: RequestsReader): Promise<SnapshotGroups> {
  const { data, error } = await client
    .from("tariff_snapshots")
    .select(SNAPSHOT_COLUMNS)
    .order("status", { ascending: true })
    .order("activated_at", { ascending: false })
    .order("tariff_id", { ascending: true })
    .range(0, SNAPSHOT_LIMIT);
  if (error) throw error;
  const all = (data as unknown as RawSnapshot[]).map(buildSnapshot);
  const shown = all.slice(0, SNAPSHOT_LIMIT);
  const modes = [...new Set(shown.flatMap((s) => s.modes))].sort((a, b) => {
    const [ia, ib] = [MODE_ORDER.indexOf(a), MODE_ORDER.indexOf(b)];
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || (a < b ? -1 : a > b ? 1 : 0);
  });
  return { groups: modes.map((mode) => ({ mode, snapshots: shown.filter((s) => s.modes.includes(mode)) })), truncated: all.length > SNAPSHOT_LIMIT };
}

// ── the reviewer's act (SECURITY DEFINER RPCs, migration 0036 — the only write paths) ───────────
export async function activateRateImport(client: RpcCaller, req: ActivationRequest): Promise<void> {
  const args: Record<string, unknown> = { p_import_id: req.importId, p_acknowledged_warning_codes: req.codes };
  if (req.validTo) args.p_reviewer_valid_to = req.validTo;
  const { error } = await client.rpc("activate_rate_import", args);
  if (error) throw error;
}

export async function rejectRateImport(client: RpcCaller, importId: string, reason: string): Promise<void> {
  const { error } = await client.rpc("reject_rate_import", { p_import_id: importId, p_reason: reason });
  if (error) throw error;
}

/** reject_rate_import's rule: a reason of 1–1000 characters once trimmed. */
export function rejectionReason(raw: string): { ok: true; reason: string } | { ok: false; message: string } {
  const reason = raw.trim();
  if (reason.length === 0) return { ok: false, message: "A rejection needs a reason — say what is wrong with this import." };
  if ([...reason].length > 1000) return { ok: false, message: "Keep the rejection reason to at most 1000 characters." };
  return { ok: true, reason };
}
