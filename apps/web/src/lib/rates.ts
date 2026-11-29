/**
 * Rates page data: the caller's rate imports, one import's report, and the tariff snapshots — read ONLY through the
 * amount-free read RPCs of migration 0042 (rate_import_list, rate_import_report, rate_snapshot_list,
 * rate_imports_pending): tenant-scoped and role-checked in the database, SECURITY DEFINER, and the browser role has no
 * direct read of rate_imports / tariff_snapshots / rate_mappings any more (owner decision 2026-11-29: the diff shows
 * Δ% and the source cell only — no buy amount, or any rate amount, reaches the browser). The database computes Δ%
 * (one decimal, half away from zero); this module only words it. Proof: supabase/tests/dash_rate_reads.sql.
 *
 * Every payload is parsed as an ALLOWLIST: each value is picked by name and shape-checked, so a key the RPC might
 * one day carry by mistake (an amount, a message, the tariff) never reaches a component or the browser
 * (rates.test.ts feeds it leaky payloads). A part that does not parse is shown as unreadable and blocks activation
 * (fail closed). Untrusted strings (file names, carriers, cells, a rejection reason) are rendered as React text only.
 * Activation and rejection are the reviewer RPCs activate_rate_import / reject_rate_import; the database is the
 * authority on every rule, and the checks here only explain a refusal before it happens.
 */

import { issueLabel } from "./format";
import { cursorOf, parseCursor } from "./dashboard";
import type { RpcCaller } from "./approve";
import type { Role } from "./roles";

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isStr = (x: unknown): x is string => typeof x === "string";
const isCount = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x) && x >= 0;
const strOrNull = (x: unknown): string | null => (isStr(x) ? x : null);
const countOrNull = (x: unknown): number | null => (isCount(x) ? x : null);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CODE_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const dateOrNull = (x: unknown): string | null => (isStr(x) && DATE_RE.test(x) ? x : null);
const strArray = (x: unknown): string[] | null => (Array.isArray(x) && x.every(isStr) ? [...x] : null);

/** The narrow RPC slice of a Supabase client these reads need (structural: no supabase-js type dependency). */
export interface RpcReader {
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}

/**
 * Keys that carry an amount or a raw stored document in packages/rates' shapes (DiffSide.amount, DiffChange
 * old/new/delta, ChargeWire rate/min/max/breaks/bands/zone_rates, money minor units, an issue's message, the tariff
 * and provenance jsonb, the hashes over them). None may appear anywhere in a parsed view (tested). (A stored diff or
 * activation document is caught by its inner keys — amount, old/new, content_hash — so the view keeps its own
 * amount-free `diff` and `activation`.)
 */
export const FORBIDDEN_RATE_KEYS = [
  "amount", "rate", "rates", "min", "max", "delta", "old", "new", "buy", "sell", "price", "cost", "minor", "total", "totals",
  "breaks", "bands", "zone_rates", "message", "tariff", "provenance", "spec", "content_hash", "canonical_hash", "diff_hash", "price_kind",
] as const;

/** The forbidden keys found anywhere in a value — for the tests, and a server log if a payload ever carried one. */
export function forbiddenKeysIn(x: unknown): string[] {
  const found = new Set<string>();
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (isObj(v)) {
      for (const [k, child] of Object.entries(v)) {
        if ((FORBIDDEN_RATE_KEYS as readonly string[]).includes(k)) found.add(k);
        walk(child);
      }
    }
  };
  walk(x);
  return [...found].sort();
}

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
  /** The source cell, "Sheet!B7"; null when the issue has none — or when the database withheld it (`withheld`). */
  cell: string | null;
  /** The issue names a cell whose sheet name may state an amount: not shown (0042 rate_cell_ref). */
  withheld: boolean;
}
export interface IssueGroup {
  code: string;
  label: string;
  items: IssueItem[];
}

/** Issues grouped by code in order of first appearance. Severity exactly "warn" is a warning; anything else blocks
 *  (the database's own rule — fail closed, ASSUMPTIONS N1). null when the list is unreadable. Never a message: the
 *  database does not return one (the interpreter quotes cell text into it — an amount, often). */
function parseIssues(x: unknown): { blocking: IssueGroup[]; warnings: IssueGroup[] } | null {
  if (!Array.isArray(x)) return null;
  const groups = { blocking: new Map<string, IssueGroup>(), warnings: new Map<string, IssueGroup>() };
  for (const i of x) {
    if (!isObj(i) || !isStr(i.code) || !CODE_RE.test(i.code)) return null;
    const into = i.severity === "warn" ? groups.warnings : groups.blocking;
    const g = into.get(i.code) ?? { code: i.code, label: issueLabel(i.code), items: [] };
    g.items.push({ cell: strOrNull(i.cell), withheld: i.cell_withheld === true });
    into.set(i.code, g);
  }
  return { blocking: [...groups.blocking.values()], warnings: [...groups.warnings.values()] };
}
const codeList = (x: unknown): string[] | null => {
  const a = strArray(x);
  return a && a.every((c) => CODE_RE.test(c)) ? [...new Set(a)].sort() : null;
};

// ── diff (rate_import_report: rows with a server-side Δ%, never an amount) ───────────────────────
export type DiffBucket = "ADDED" | "REMOVED" | "CHANGED" | "VALIDITY_ONLY";
export type DiffCounts = Record<DiffBucket | "UNCHANGED", number>;
const BUCKETS: readonly DiffBucket[] = ["ADDED", "REMOVED", "CHANGED", "VALIDITY_ONLY"];

export interface ChangeView {
  /** rate | min | max | break … | band … | basis | currency | category | percent_of | fuel | zone_rates; null = other. */
  field: string | null;
  kind: "amount" | "term" | "structure" | "other";
  /** The database's Δ%: (new − old) ÷ |old| × 100, one decimal, half away from zero; null when none (see `na`). */
  delta_pct: string | null;
  direction: "up" | "down" | "same" | null;
  /** Why an amount change has no Δ%. */
  na: "added" | "removed" | "currency_changed" | "no_base" | "not_numeric" | null;
  /** A term's codes (currency, basis, …) before / after; never an amount. */
  was: string | null;
  now: string | null;
}
export interface Validity {
  from: string | null;
  to: string | null;
}
export interface DiffRowView {
  bucket: DiffBucket;
  mode: string | null;
  carrier: string | null;
  origin: string | null;
  destination: string | null;
  equipment: string | null;
  charge: string | null;
  old_valid: Validity | null;
  new_valid: Validity | null;
  /** The new side's sheet cell (a removed row: the old line's); null when withheld or unknown. */
  source_cell: string | null;
  source_withheld: boolean;
  /** The old line's cell in the previous sheet. */
  prev_cell: string | null;
  changes: ChangeView[];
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
  counts: DiffCounts;
  /** The rows each bucket holds, counted by the database (what paging can reach). */
  row_counts: Record<DiffBucket, number> | null;
  /** One page of the requested bucket, sorted by |Δ%| (the database's order). */
  rows: DiffRowView[];
  /** Every row of the requested bucket (the page is a slice of them). */
  rows_total: number;
  /** At most the report's lane cap. */
  coverage: CoverageView[];
  coverage_total: number;
}

export function parseDiffCounts(x: unknown): DiffCounts | null {
  if (!isObj(x)) return null;
  const { ADDED, REMOVED, CHANGED, VALIDITY_ONLY, UNCHANGED } = x;
  if (![ADDED, REMOVED, CHANGED, VALIDITY_ONLY, UNCHANGED].every(isCount)) return null;
  return { ADDED, REMOVED, CHANGED, VALIDITY_ONLY, UNCHANGED } as DiffCounts;
}

const CHANGE_KINDS = new Set(["amount", "term", "structure", "other"]);
const DIRECTIONS = new Set(["up", "down", "same"]);
const NA = new Set(["added", "removed", "currency_changed", "no_base", "not_numeric"]);
/** The server's Δ% form: an optional minus, digits, one decimal. */
const PCT_RE = /^-?\d{1,9}\.\d$/;

function parseChange(x: unknown): ChangeView | null {
  if (!isObj(x) || !CHANGE_KINDS.has(x.kind as string)) return null;
  const kind = x.kind as ChangeView["kind"];
  const term = kind === "term";
  return {
    field: strOrNull(x.field),
    kind,
    delta_pct: kind === "amount" && isStr(x.delta_pct) && PCT_RE.test(x.delta_pct) ? x.delta_pct : null,
    direction: kind === "amount" && DIRECTIONS.has(x.direction as string) ? (x.direction as ChangeView["direction"]) : null,
    na: kind === "amount" && NA.has(x.na as string) ? (x.na as ChangeView["na"]) : null,
    // codes only (a currency, a basis, a charge list) — and never on an amount change
    was: term && isStr(x.was) && /^[A-Z0-9_,]{1,250}$/.test(x.was) ? x.was : null,
    now: term && isStr(x.now) && /^[A-Z0-9_,]{1,250}$/.test(x.now) ? x.now : null,
  };
}
const parseValidity = (x: unknown): Validity | null => (isObj(x) ? { from: dateOrNull(x.from), to: dateOrNull(x.to) } : null);

function parseDiffRow(x: unknown): DiffRowView | null {
  if (!isObj(x) || !BUCKETS.includes(x.bucket as DiffBucket) || !Array.isArray(x.changes)) return null;
  const changes: ChangeView[] = [];
  for (const c of x.changes) {
    const v = parseChange(c);
    if (v) changes.push(v);
  }
  return {
    bucket: x.bucket as DiffBucket,
    mode: strOrNull(x.mode), carrier: strOrNull(x.carrier), origin: strOrNull(x.origin), destination: strOrNull(x.destination),
    equipment: strOrNull(x.equipment), charge: strOrNull(x.charge),
    old_valid: parseValidity(x.old_valid), new_valid: parseValidity(x.new_valid),
    source_cell: strOrNull(x.source_cell), source_withheld: x.source_withheld === true, prev_cell: strOrNull(x.prev_cell),
    changes,
    max_abs_delta_pct: isStr(x.max_abs_delta_pct) && /^\d{1,9}\.\d$/.test(x.max_abs_delta_pct) ? x.max_abs_delta_pct : null,
  };
}

const COVERAGE_STATUS = new Set(["kept", "added", "dropped", "changed"]);
function parseCoverage(x: unknown): CoverageView | null {
  if (!isObj(x)) return null;
  const { mode, carrier, origin, destination, status } = x;
  const [before, after] = [strArray(x.before), strArray(x.after)];
  if (![mode, carrier, origin, destination].every(isStr) || !COVERAGE_STATUS.has(status as string) || !before || !after) return null;
  return { mode, carrier, origin, destination, before, after, status } as CoverageView;
}

/** A change's Δ% (or why there is none) in words. Only the database's one-decimal figure is ever shown. */
export function formatDeltaPct(c: ChangeView): string {
  if (c.kind === "term") return `${c.was ?? "?"} → ${c.now ?? "?"}`;
  if (c.kind !== "amount") return "changed";
  if (c.na === "added") return "new";
  if (c.na === "removed") return "removed";
  if (c.na === "currency_changed") return "currency changed";
  if (c.na === "no_base") return "no base";
  if (c.delta_pct === null || !PCT_RE.test(c.delta_pct)) return "—";
  const abs = c.delta_pct.replace(/^-/, "");
  if (/^0+\.0$/.test(abs)) return c.direction === "up" ? "+<0.1%" : c.direction === "down" ? "−<0.1%" : "0.0%";
  return c.delta_pct.startsWith("-") ? `−${abs}%` : `+${abs}%`;
}

// ── reconciliation and the row ribbon ───────────────────────────────────────────────────────────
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
  /** Rate lines produced; null when the stored counts do not say. */
  lines: number | null;
  /** mapped + skipped + rejected = source rows (and, per table, the interpreter's own check). */
  balanced: boolean;
  tables: TableReconciliationView[];
}

const pairs = (x: unknown): [string, number][] | null =>
  Array.isArray(x) && x.every((p) => Array.isArray(p) && p.length === 2 && isStr(p[0]) && isCount(p[1])) ? (x as [string, number][]).map(([k, n]) => [k, n]) : null;

function parseTable(x: unknown): TableReconciliationView | null {
  if (!isObj(x) || !isStr(x.sheet) || !isCount(x.table)) return null;
  const { data_rows, mapped, skipped, rejected, lines } = x;
  if (![data_rows, mapped, skipped, rejected, lines].every(isCount)) return null;
  const [byReason, byCode] = [pairs(x.skipped_by_reason), pairs(x.rejected_by_code)];
  if (!byReason || !byCode) return null;
  const adds = (mapped as number) + (skipped as number) + (rejected as number) === data_rows;
  return {
    sheet: x.sheet, table: x.table, data_rows, mapped, skipped, rejected, lines,
    skipped_by_reason: byReason, rejected_by_code: byCode, balanced: adds && x.balanced !== false,
  } as TableReconciliationView;
}

function parseReconciliation(x: unknown): ReconciliationView | null {
  if (!isObj(x) || !Array.isArray(x.tables)) return null;
  const tables: TableReconciliationView[] = [];
  for (const t of x.tables) {
    const v = parseTable(t);
    if (!v) return null;
    tables.push(v);
  }
  if (tables.length > 0) {
    const sum = (k: "data_rows" | "mapped" | "skipped" | "rejected" | "lines") => tables.reduce((n, t) => n + t[k], 0);
    return {
      source_rows: sum("data_rows"), mapped: sum("mapped"), skipped: sum("skipped"), rejected: sum("rejected"),
      lines: sum("lines"), balanced: tables.every((t) => t.balanced), tables,
    };
  }
  // an import stored before 0038: the flat totals only
  const c = isObj(x.counts) ? x.counts : {};
  const [m, k, r] = [c.mapped, c.skipped, c.rejected];
  if (![m, k, r].every(isCount)) return null;
  const s = isCount(c.source_rows) ? c.source_rows : (m as number) + (k as number) + (r as number);
  return { source_rows: s, mapped: m as number, skipped: k as number, rejected: r as number, lines: countOrNull(c.lines), balanced: (m as number) + (k as number) + (r as number) === s, tables: [] };
}

/** A mapped source row: the rate lines its row produced (from each line's own cell, 0042). */
export interface SourceRow {
  sheet: string;
  table: number | null;
  row: number;
  lines: number;
}
function parseSourceRows(x: unknown): SourceRow[] {
  if (!Array.isArray(x)) return [];
  return x.flatMap((r) =>
    isObj(r) && isStr(r.sheet) && isCount(r.row) && isCount(r.lines) ? [{ sheet: r.sheet, table: countOrNull(r.table), row: r.row, lines: r.lines }] : [],
  );
}

export interface RibbonCell {
  /** The source row; null when it cannot be stated exactly (never guessed). */
  row: number | null;
  kind: "mapped" | "skipped" | "rejected";
  /** A mapped row's rate lines. */
  lines?: number;
  /** Why a row was skipped (the mapping's reason) or rejected (the issue code). */
  label?: string;
  /** The issue cell that locates a skipped or rejected row. */
  via?: string;
}
export interface RibbonTable {
  sheet: string;
  table: number;
  cells: RibbonCell[];
  /** Every cell carries its row number. */
  exact: boolean;
  /** Too many rows for a ribbon: shown as a proportional bar of the counts. */
  compact: boolean;
}
/** Above this many source rows a table is a proportional bar, not a cell per row. */
export const RIBBON_MAX_CELLS = 120;

const rowOf = (cell: string | null): { sheet: string; row: number } | null => {
  const m = cell ? /^(.*)![A-Z]{1,3}(\d{1,7})$/.exec(cell) : null;
  return m ? { sheet: m[1]!, row: Number(m[2]) } : null;
};

/** Issue codes that name a row (a note, a hidden or expired row) — a column-level code's cell is a header cell and never
 *  locates a source row. A rejected row is located by its rejection code (the table's rejected_by_code). */
const ROW_CODES = new Set(["INGEST_NOTE_WITH_AMOUNT", "INGEST_NOTE_IGNORED", "INGEST_HIDDEN_ROW_IGNORED", "INGEST_EXPIRED_ROWS"]);

/**
 * One cell per source row, per table. Mapped rows come from their lines' own cells (exact). A skipped or rejected row is
 * numbered only when it can be stated: the table's rows are a contiguous block of `data_rows` rows holding every mapped
 * row, and exactly one such block has each of its other rows named by a row-level issue (a skipped row by a note /
 * hidden / expired-row issue, a rejected one by a blocking issue of a code the table rejected rows for), in the table's
 * skipped and rejected counts. Otherwise those rows are cells without a number, after the rest — never guessed. Rows
 * of a sheet with more than one table are matched by the table number the line id carries.
 */
export function buildRibbon(
  tables: readonly TableReconciliationView[],
  rows: readonly SourceRow[],
  issues: readonly { code: string; severity: "warn" | "block"; cell: string | null }[],
): RibbonTable[] {
  return tables.map((t) => {
    if (t.data_rows > RIBBON_MAX_CELLS) return { sheet: t.sheet, table: t.table, cells: [], exact: false, compact: true };
    const oneTable = tables.filter((o) => o.sheet === t.sheet).length === 1;
    const mine = rows.filter((r) => r.sheet === t.sheet && (r.table === t.table || (r.table === null && oneTable)));
    const reasons = t.skipped_by_reason.filter(([, n]) => n > 0);
    const skipLabel = reasons.length === 1 ? reasons[0]![0] : "skipped";
    const unnumbered = (kind: RibbonCell["kind"], n: number, label?: string): RibbonCell[] =>
      Array.from({ length: n }, () => (label ? { row: null, kind, label } : { row: null, kind }));
    if (mine.length !== t.mapped || mine.length === 0) {
      return {
        sheet: t.sheet, table: t.table, exact: false, compact: false,
        cells: [...unnumbered("mapped", t.mapped), ...unnumbered("skipped", t.skipped, skipLabel), ...unnumbered("rejected", t.rejected)],
      };
    }
    const mapped: RibbonCell[] = [...mine].sort((a, b) => a.row - b.row).map((r) => ({ row: r.row, kind: "mapped", lines: r.lines }));
    const taken = new Set(mine.map((r) => r.row));
    const [lo, hi] = [Math.min(...taken), Math.max(...taken)];
    const rejectCodes = new Set(t.rejected_by_code.map(([c]) => c));
    // the rows each row-level issue names (the first issue on a row wins)
    const pins = new Map<number, RibbonCell>();
    for (const i of issues) {
      const at = rowOf(i.cell);
      if (!at || at.sheet !== t.sheet || taken.has(at.row) || pins.has(at.row)) continue;
      if (i.severity === "block" && rejectCodes.has(i.code)) pins.set(at.row, { row: at.row, kind: "rejected", label: i.code, via: i.cell! });
      else if (ROW_CODES.has(i.code)) pins.set(at.row, { row: at.row, kind: "skipped", label: skipLabel, via: i.cell! });
    }
    const fits: RibbonCell[][] = [];
    for (let s = Math.max(1, hi - t.data_rows + 1); s <= lo; s++) {
      const others: RibbonCell[] = [];
      for (let r = s; r < s + t.data_rows; r++) {
        if (taken.has(r)) continue;
        const p = pins.get(r);
        if (!p) break;
        others.push(p);
      }
      if (others.length === t.data_rows - t.mapped
          && others.filter((c) => c.kind === "skipped").length === t.skipped && others.filter((c) => c.kind === "rejected").length === t.rejected) {
        fits.push(others);
      }
    }
    if (fits.length === 1) {
      return { sheet: t.sheet, table: t.table, exact: true, compact: false, cells: [...mapped, ...fits[0]!].sort((a, b) => a.row! - b.row!) };
    }
    return {
      sheet: t.sheet, table: t.table, exact: false, compact: false,
      cells: [...mapped, ...unnumbered("skipped", t.skipped, skipLabel), ...unnumbered("rejected", t.rejected)],
    };
  });
}

// ── tariffs, carriers, snapshots ────────────────────────────────────────────────────────────────
export interface TariffHead {
  id: string;
  version: string;
  valid_from: string;
  /** null: the sheet states no end (INGEST_UFN) — the reviewer supplies one at activation. */
  valid_to: string | null;
  modes: string[];
  lines: number;
  charges: number;
}
function parseHeads(x: unknown): TariffHead[] | null {
  if (!Array.isArray(x)) return null;
  const out: TariffHead[] = [];
  for (const h of x) {
    if (!isObj(h) || !isStr(h.id) || !isStr(h.version) || !isStr(h.valid_from) || !(h.valid_to === null || isStr(h.valid_to))) return null;
    const modes = strArray(h.modes);
    if (!modes || !isCount(h.lines)) return null;
    out.push({ id: h.id, version: h.version, valid_from: h.valid_from, valid_to: h.valid_to, modes, lines: h.lines, charges: countOrNull(h.charges) ?? 0 });
  }
  return out;
}

export interface CarrierView {
  mode: string;
  carrier: string;
  /** Charge codes in order of first appearance. */
  charges: string[];
  /** Codes included in the freight ("incl."). */
  included: string[];
  first_row: number | null;
  last_row: number | null;
}
function parseCarriers(x: unknown): CarrierView[] {
  if (!Array.isArray(x)) return [];
  return x.flatMap((c) => {
    if (!isObj(c) || !isStr(c.mode) || !isStr(c.carrier)) return [];
    return [{ mode: c.mode, carrier: c.carrier, charges: strArray(c.charges) ?? [], included: strArray(c.included) ?? [], first_row: countOrNull(c.first_row), last_row: countOrNull(c.last_row) }];
  });
}

export interface SnapshotView {
  id: string;
  import_id: string;
  tariff_id: string;
  version: string;
  modes: string[];
  valid_from: string;
  valid_to: string;
  status: string;
  chip: Chip;
  activated_by_email: string | null;
  activated_at: string;
  superseded_from: string | null;
  superseded_by_import: string | null;
  reviewer_valid_to: string | null;
  lines: number;
  file_name: string | null;
  /** In a report: replaces | retires (before activation), written | replaced | retired (after). */
  role: string | null;
}
function parseSnapshot(x: unknown): SnapshotView | null {
  if (!isObj(x) || !isStr(x.id) || !isStr(x.import_id) || !isStr(x.tariff_id) || !isStr(x.version) || !isStr(x.status)) return null;
  const modes = strArray(x.modes);
  if (!modes || !isStr(x.valid_from) || !isStr(x.valid_to) || !isStr(x.activated_at)) return null;
  return {
    id: x.id, import_id: x.import_id, tariff_id: x.tariff_id, version: x.version, modes, valid_from: x.valid_from, valid_to: x.valid_to,
    status: x.status, chip: snapshotChip(x.status), activated_by_email: strOrNull(x.activated_by_email), activated_at: x.activated_at,
    superseded_from: dateOrNull(x.superseded_from), superseded_by_import: strOrNull(x.superseded_by_import),
    reviewer_valid_to: dateOrNull(x.reviewer_valid_to), lines: countOrNull(x.lines) ?? 0, file_name: strOrNull(x.file_name), role: strOrNull(x.role),
  };
}

// ── the import view ─────────────────────────────────────────────────────────────────────────────
/** What the activation rule needs — from the report, handed to the browser's Activate panel, and recomputed from a
 *  fresh read by the server action. */
export interface ActivationFacts {
  import_id: string;
  status: string;
  /** Distinct codes of the issues that block (severity not "warn"), sorted — over every issue, not the page's. */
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
  issue_total: number;
  reconciliation: ReconciliationView | null;
  ribbon: RibbonTable[];
  tariffs: TariffHead[] | null;
  carriers: CarrierView[];
  diff: DiffView | null;
  supersedes: { snapshots: SnapshotView[]; retired_from: string | null; truncated: boolean };
  activation: { by: string | null; at: string; acknowledged: string[]; reviewer_valid_to: string | null } | null;
  rejection: { by: string | null; at: string; reason: string | null } | null;
  superseded_at: string | null;
  facts: ActivationFacts;
}

/** Pure: rate_import_report's output → the review's view, picking every value by name (an allowlist). null when the
 *  payload is not a report. */
export function parseImportReport(x: unknown): ImportView | null {
  if (!isObj(x) || !isObj(x.import)) return null;
  const i = x.import;
  if (!isStr(i.id) || !UUID_RE.test(i.id) || !isStr(i.status) || !isStr(i.file_name) || !isStr(i.mapping_id) || !isCount(i.mapping_version) || !isStr(i.created_at)) {
    return null;
  }
  const issues = parseIssues(x.issues);
  const [blockingCodes, warningCodes] = [codeList(x.blocking_codes), codeList(x.warning_codes)];
  const issuesReadable = issues !== null && blockingCodes !== null && warningCodes !== null;
  const counts = parseDiffCounts(x.diff_counts);
  const rc = isObj(x.row_counts) ? x.row_counts : null;
  const diff: DiffView | null = counts && Array.isArray(x.diff_rows)
    ? {
        counts,
        row_counts: rc && BUCKETS.every((b) => isCount(rc[b])) ? (Object.fromEntries(BUCKETS.map((b) => [b, rc[b]])) as Record<DiffBucket, number>) : null,
        rows: x.diff_rows.flatMap((r) => parseDiffRow(r) ?? []),
        rows_total: countOrNull(x.rows_total) ?? x.diff_rows.length,
        coverage: Array.isArray(x.coverage) ? x.coverage.flatMap((c) => parseCoverage(c) ?? []) : [],
        coverage_total: countOrNull(x.coverage_total) ?? (Array.isArray(x.coverage) ? x.coverage.length : 0),
      }
    : null;
  const tariffs = parseHeads(x.tariffs);
  const reconciliation = parseReconciliation(x.reconciliation);
  const flatIssues = Array.isArray(x.issues)
    ? x.issues.flatMap((it) => (isObj(it) && isStr(it.code) ? [{ code: it.code, severity: it.severity === "warn" ? ("warn" as const) : ("block" as const), cell: strOrNull(it.cell) }] : []))
    : [];
  const sup = isObj(x.supersedes) ? x.supersedes : {};
  const acknowledged = codeList(i.acknowledged_warning_codes) ?? [];
  return {
    id: i.id,
    status: i.status,
    chip: importChip(i.status),
    file_name: i.file_name,
    file_sha256: isStr(i.file_sha256) ? i.file_sha256 : "",
    mapping_id: i.mapping_id,
    mapping_version: i.mapping_version,
    created_at: i.created_at,
    created_by: isStr(i.created_by) ? i.created_by : "",
    blocking: issues?.blocking ?? [],
    warnings: issues?.warnings ?? [],
    issue_total: countOrNull(x.issue_total) ?? 0,
    reconciliation,
    ribbon: reconciliation ? buildRibbon(reconciliation.tables, parseSourceRows(x.rows), flatIssues) : [],
    tariffs,
    carriers: parseCarriers(x.carriers),
    diff,
    supersedes: {
      snapshots: Array.isArray(sup.snapshots) ? sup.snapshots.flatMap((s) => parseSnapshot(s) ?? []) : [],
      retired_from: dateOrNull(sup.retired_from),
      truncated: sup.truncated === true,
    },
    activation: isStr(i.activated_at)
      ? { by: strOrNull(i.activated_by_email), at: i.activated_at, acknowledged, reviewer_valid_to: dateOrNull(i.reviewer_valid_to) }
      : null,
    rejection: isStr(i.rejected_at) ? { by: strOrNull(i.rejected_by_email), at: i.rejected_at, reason: strOrNull(i.rejection_reason) } : null,
    superseded_at: strOrNull(i.superseded_at),
    facts: {
      import_id: i.id,
      status: i.status,
      blocking_codes: blockingCodes ?? [],
      warning_codes: warningCodes ?? [],
      valid_froms: (tariffs ?? []).map((t) => t.valid_from),
      tariff_count: tariffs?.length ?? 0,
      issues_readable: issuesReadable,
      diff_readable: diff !== null,
      tariffs_readable: tariffs !== null,
    },
  };
}

/** One tariff of the import with the snapshot it touches: before activation the active one of the same tariff id it
 *  would replace; after, the one it replaced and the one it wrote. */
export interface TariffRowView {
  head: TariffHead;
  replaces: SnapshotView | null;
  written: SnapshotView | null;
}
export interface Supersession {
  rows: TariffRowView[];
  /** The mapping's other active snapshots an activation retires (0038) — or, after, those it retired. */
  retired: SnapshotView[];
  /** Before activation: the date a retired snapshot would stop (the import's earliest valid_from). */
  retiredFrom: string | null;
  truncated: boolean;
}
export function supersessionRows(view: ImportView): Supersession {
  const snaps = view.supersedes.snapshots;
  const pick = (h: TariffHead, roles: string[]) => snaps.find((s) => s.tariff_id === h.id && roles.includes(s.role ?? "")) ?? null;
  return {
    rows: (view.tariffs ?? []).map((head) => ({ head, replaces: pick(head, ["replaces", "replaced"]), written: pick(head, ["written"]) })),
    retired: snaps.filter((s) => s.role === "retires" || s.role === "retired"),
    retiredFrom: view.supersedes.retired_from,
    truncated: view.supersedes.truncated,
  };
}

const PENDING = new Set(["draft", "blocked", "ready"]);
/** What the signed-in user's role may do with this import: act (activate / reject), read only, or nothing left to do.
 *  The RPCs refuse a viewer anyway (QA403); this only decides which controls exist. */
export function reviewMode(role: Role | null, status: string): "act" | "read-only" | "closed" {
  if (!PENDING.has(status)) return "closed";
  if (status === "draft") return "read-only";
  return role === "reviewer" || role === "owner" ? "act" : "read-only";
}

// ── the reviewer's end date (INGEST_UFN) ────────────────────────────────────────────────────────
/** activate_rate_import's span for a reviewer's end date: at most this many days after each tariff's
 *  valid_from (INVENTED — research O2, ASSUMPTIONS N2; mirrors packages/rates MAX_REVIEWER_SPAN_DAYS). */
export const MAX_REVIEWER_SPAN_DAYS = 400;
const DAY_MS = 86_400_000;

function isIsoDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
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

/** The Activate panel's note: what an activation supersedes (migrations 0038–0039, ASSUMPTIONS N15) — the mapping's
 *  whole active set, which the report lists under "Supersedes". */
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
  /** Warning codes not yet acknowledged. */
  left: number;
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
 * Whether the reviewer may activate, given the import's facts, the warning codes they acknowledged and the end date
 * they typed. The browser uses it to enable the button; the server action re-runs it on a fresh read before calling
 * activate_rate_import, which enforces the same rules (migration 0036).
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
    reasons.push(`Resolve the blocking issues below (${n} kind${n === 1 ? "" : "s"}) — fix the sheet or the mapping and re-run the import.`);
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
    left,
    needs_end_date: ufn,
    end_date_bounds: ufn ? reviewerValidToBounds(facts.valid_froms) : null,
    request: allowed ? { importId: facts.import_id, codes: [...facts.warning_codes], validTo: endDate } : null,
  };
}

// ── reads (the 0042 RPCs, through the caller's session) ─────────────────────────────────────────
/** Imports per list page — keyset-paged like the request lists (review R2 #9). */
export const IMPORT_PAGE_SIZE = 50;

export interface ImportListItem {
  id: string;
  status: string;
  chip: Chip;
  file_name: string;
  mapping_id: string;
  mapping_version: number;
  created_at: string;
  activated_at: string | null;
  blocking: number | null;
  warnings: number | null;
  /** null when the stored diff has no readable counts. */
  diff: DiffCounts | null;
  tariffs: number;
  lines: number;
  valid_from: string | null;
  valid_to: string | null;
}
function parseListItem(r: unknown): ImportListItem | null {
  if (!isObj(r) || !isStr(r.id) || !UUID_RE.test(r.id) || !isStr(r.status) || !isStr(r.file_name) || !isStr(r.mapping_id)
      || !isCount(r.mapping_version) || !isStr(r.created_at)) return null;
  return {
    id: r.id, status: r.status, chip: importChip(r.status), file_name: r.file_name, mapping_id: r.mapping_id, mapping_version: r.mapping_version,
    created_at: r.created_at, activated_at: strOrNull(r.activated_at), blocking: countOrNull(r.blocking), warnings: countOrNull(r.warnings),
    diff: parseDiffCounts(r.diff_counts), tariffs: countOrNull(r.tariffs) ?? 0, lines: countOrNull(r.lines) ?? 0,
    valid_from: dateOrNull(r.valid_from), valid_to: dateOrNull(r.valid_to),
  };
}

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
export async function listRateImports(client: RpcReader, opts: { page?: number; after?: string; before?: string } = {}): Promise<ImportPage> {
  let page = Math.max(0, Math.trunc(opts.page ?? 0));
  const after = parseCursor(opts.after);
  const before = after ? null : parseCursor(opts.before);
  const args: Record<string, unknown> = { p_limit: IMPORT_PAGE_SIZE };
  if (after) Object.assign(args, { p_older_ts: after.ts, p_older_id: after.id });
  if (before) Object.assign(args, { p_newer_ts: before.ts, p_newer_id: before.id });
  const { data, error } = await client.rpc("rate_import_list", args);
  if (error) throw error;
  const rows = Array.isArray(data) ? data : [];
  const more = rows.length > IMPORT_PAGE_SIZE;
  const pageRows = rows.slice(0, IMPORT_PAGE_SIZE);
  const ascending = before !== null;
  if (ascending) pageRows.reverse();
  const items = pageRows.flatMap((r) => parseListItem(r) ?? []);
  const [first, last] = [items[0], items.at(-1)];
  if (before) {
    if (!more) page = 0;
    return { items, page, hasMore: last !== undefined, older: last ? cursorOf(last) : null, newer: more && first ? cursorOf(first) : null };
  }
  return { items, page, hasMore: more, older: more && last ? cursorOf(last) : null, newer: after && first ? cursorOf(first) : null };
}

const errorCode = (e: unknown): string | null => (isObj(e) && isStr(e.code) ? e.code : null);

// ── the diff's paging (rate_import_report p_bucket / p_offset / p_limit / p_lanes) ─────────────────────────────────
export type DiffBucketParam = "all" | "changed" | "added" | "removed" | "validity";
const BUCKET_PARAMS: readonly DiffBucketParam[] = ["all", "changed", "added", "removed", "validity"];
/** The bucket parameter each diff bucket is asked for by. */
export const BUCKET_PARAM: Record<DiffBucket, DiffBucketParam> = { CHANGED: "changed", ADDED: "added", REMOVED: "removed", VALIDITY_ONLY: "validity" };
/** Rows on the first view of a bucket (the largest movements); then pages of DIFF_PAGE_ROWS. */
export const DIFF_FIRST_ROWS = 12;
export const DIFF_PAGE_ROWS = 100;
/** Lanes in the coverage cards on the first view; "show all" asks for up to LANES_ALL (the RPC's cap). */
export const LANES_FIRST = 60;
export const LANES_ALL = 2000;

export interface DiffQuery {
  bucket: DiffBucketParam;
  offset: number;
  limit: number;
  lanes: number;
}

const first = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

/** The diff's page from the URL (untrusted): `b` a bucket, `o` an offset, `rows=all` pages of DIFF_PAGE_ROWS, `lanes=all`. */
export function diffQuery(sp: Record<string, string | string[] | undefined>): DiffQuery {
  const b = first(sp.b);
  const o = first(sp.o);
  const offset = o && /^\d{1,7}$/.test(o) ? Number(o) : 0;
  const paging = first(sp.rows) === "all" || offset > 0;
  return {
    bucket: b && (BUCKET_PARAMS as readonly string[]).includes(b) ? (b as DiffBucketParam) : "all",
    offset,
    limit: paging ? DIFF_PAGE_ROWS : DIFF_FIRST_ROWS,
    lanes: first(sp.lanes) === "all" ? LANES_ALL : LANES_FIRST,
  };
}

/** The rows shown (1-based, inclusive) and the previous / next page's offsets, from the bucket's server total. */
export function diffPager(total: number, offset: number, limit: number): { from: number; to: number; prev: number | null; next: number | null } {
  if (total === 0 || offset >= total) return { from: 0, to: 0, prev: offset > 0 ? Math.max(0, offset - limit) : null, next: null };
  const to = Math.min(total, offset + limit);
  return { from: offset + 1, to, prev: offset === 0 ? null : Math.max(0, offset - limit), next: to < total ? to : null };
}

/** One import of the caller's tenant, or null when it does not exist there (QA404) — a non-uuid is never sent. */
export async function getRateImport(
  client: RpcReader,
  id: string,
  q: DiffQuery = { bucket: "all", offset: 0, limit: DIFF_FIRST_ROWS, lanes: LANES_FIRST },
): Promise<ImportView | null> {
  if (!UUID_RE.test(id)) return null;
  const { data, error } = await client.rpc("rate_import_report", { p_import_id: id, p_bucket: q.bucket, p_offset: q.offset, p_limit: q.limit, p_lanes: q.lanes });
  if (error) {
    if (errorCode(error) === "QA404") return null;
    throw error;
  }
  const leaked = forbiddenKeysIn(data);
  if (leaked.length > 0) console.error(`rate_import_report returned keys outside its contract (dropped by the parser): ${leaked.join(", ")}`);
  return parseImportReport(data);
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
export async function listSnapshots(client: RpcReader): Promise<SnapshotGroups> {
  const { data, error } = await client.rpc("rate_snapshot_list", { p_limit: SNAPSHOT_LIMIT });
  if (error) throw error;
  const body = isObj(data) ? data : {};
  const shown = Array.isArray(body.snapshots) ? body.snapshots.flatMap((s) => parseSnapshot(s) ?? []) : [];
  const modes = [...new Set(shown.flatMap((s) => s.modes))].sort((a, b) => {
    const [ia, ib] = [MODE_ORDER.indexOf(a), MODE_ORDER.indexOf(b)];
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || (a < b ? -1 : a > b ? 1 : 0);
  });
  return { groups: modes.map((mode) => ({ mode, snapshots: shown.filter((s) => s.modes.includes(mode)) })), truncated: body.truncated === true };
}

/** The caller's imports awaiting a decision (ready or blocked); null when it cannot be read — the shell then shows
 *  no count rather than failing the page. */
export async function countPendingImports(client: RpcReader): Promise<number | null> {
  try {
    const { data, error } = await client.rpc("rate_imports_pending");
    if (error) return null;
    return isCount(data) ? data : null;
  } catch {
    return null;
  }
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
