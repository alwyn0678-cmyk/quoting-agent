/**
 * Display logic for the rate-import review (dashboard Stage 2, the C mockup): words and shapes derived from the
 * amount-free report (rates.ts parseImportReport). Pure — no reads, no figures that the report does not state.
 */

import type { ImportView } from "./rates";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ymd = (s: string | null): [number, number, number] | null => {
  const m = s ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(s) : null;
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? [y, mo, d] : null;
};

/** "1 Jan – 31 Mar 2027"; across years "1 Dec 2026 – 28 Feb 2027"; an open end "1 Jan 2027 – until further notice". */
export function dateRange(from: string | null, to: string | null): string {
  const a = ymd(from);
  if (!a) return "—";
  const b = ymd(to);
  const day = ([y, m, d]: [number, number, number], year: boolean) => `${d} ${MONTHS[m - 1]}${year ? ` ${y}` : ""}`;
  if (!b) return `${day(a, true)} – until further notice`;
  return `${day(a, a[0] !== b[0])} – ${day(b, true)}`;
}

/** "1 Jan 2027". */
export function dayText(date: string | null): string {
  const a = ymd(date);
  return a ? `${a[2]} ${MONTHS[a[1] - 1]} ${a[0]}` : "—";
}

/** "28 Nov 2026, 06:36 UTC". */
export function stampUtc(iso: string): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return "—";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]} ${t.getUTCFullYear()}, ${p(t.getUTCHours())}:${p(t.getUTCMinutes())} UTC`;
}

/** ISO 6346 size-type codes as a forwarder says them; anything else as its code. */
const EQUIPMENT: Record<string, string> = {
  "22G1": "20′", "42G1": "40′", "45G1": "40′ HC", "L5G1": "45′ HC", "22R1": "20′ RF", "45R1": "40′ HC RF", "*": "any",
};
export const equipmentLabel = (code: string): string => EQUIPMENT[code] ?? code;
const EQUIPMENT_ORDER = ["22G1", "22R1", "42G1", "45G1", "45R1", "L5G1"];
const byEquipment = (a: string, b: string) => {
  const [ia, ib] = [EQUIPMENT_ORDER.indexOf(a), EQUIPMENT_ORDER.indexOf(b)];
  return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || (a < b ? -1 : a > b ? 1 : 0);
};

/**
 * What each issue code means, in a sentence (mirrors packages/rates codes.ts ISSUE_CODES; a test keeps it complete).
 * The interpreter's own message is never shown: it quotes the sheet's text, which can state an amount (0042).
 */
export const ISSUE_MEANING: Record<string, string> = {
  INGEST_FILE_TYPE: "The file is not an .xlsx or .csv workbook, or it is macro-enabled.",
  INGEST_FILE_SIGNATURE: "The file's bytes are not what its extension says.",
  INGEST_FILE_TOO_BIG: "The file is over the upload size limit.",
  INGEST_TOO_LARGE: "The workbook is too large to read safely: too many sheets, rows or columns, or a range that expands past the sheet.",
  INGEST_FILE_UNREADABLE: "The file could not be decoded.",
  INGEST_FORMULA_CELL: "A cell the mapping reads holds a formula. Formulas are never evaluated.",
  INGEST_MAPPING_INVALID: "The saved mapping does not validate.",
  INGEST_MAPPING_MISMATCH: "The file does not have the layout the saved mapping describes.",
  INGEST_DATE_ORDER_UNDECLARED: "A date whose day/month order the mapping does not declare.",
  INGEST_UNMAPPED_COLUMN: "A column that is neither mapped nor ignored with a reason.",
  INGEST_UNPARSEABLE_CELL: "A cell that does not read as its column declares.",
  INGEST_NUMBER_AMBIGUOUS: "A number that could be a decimal or a thousands group, and the mapping does not say which.",
  INGEST_UNKNOWN_PLACE: "A place that is not a known code, alias or group. Nothing is matched by guesswork.",
  INGEST_UNKNOWN_CHARGE_CODE: "A charge code outside your charge catalogue.",
  INGEST_SUBJECT_TO_UNRESOLVED: "A rate is “subject to” a charge the sheet neither states nor links.",
  INGEST_CONSTANT_SOURCE_CHANGED: "The note a confirmed charge comes from no longer reads as it did when the mapping was confirmed.",
  INGEST_RANGE_SHARED_ENDPOINT: "Two ranges share an endpoint, so a value would fall in both.",
  INGEST_CURRENCY_CONFLICT: "The cell, its column and its header name different currencies.",
  INGEST_CURRENCY_MISSING: "An amount with no currency in its cell, column, header or the mapping.",
  INGEST_DUPLICATE_IN_FILE: "Two rows give the same line with overlapping validity.",
  INGEST_UFN: "Valid until further notice: the sheet states no end date, so you type one when you activate.",
  INGEST_NO_VALIDITY: "No validity date: the mapping or a reviewer must supply one.",
  INGEST_REVIEWER_VALID_TO: "The end date given is outside the allowed span.",
  INGEST_ROW_RECONCILIATION: "The row outcomes do not add up to the source rows.",
  INGEST_LOADER_ERROR: "The tariff fails the strict tariff loader the pricing engine uses.",
  INGEST_NO_LINES: "The import produced no rate line, so it would replace the active tariff with nothing.",
  INGEST_RATE_JUMP: "A rate moved more than the jump threshold against the active snapshot. Its Δ% is in the diff.",
  INGEST_LANE_DROPPED: "A lane, or an equipment type on a lane, of the active snapshot is not in this sheet.",
  INGEST_CHARGE_REMOVED: "A charge of the active snapshot is missing from a line this sheet still has.",
  INGEST_CURRENCY_CHANGED: "A charge is in another currency than in the active snapshot.",
  INGEST_EXPIRED_ROWS: "Rows already expired on the import's date: reported, not imported.",
  INGEST_HIDDEN_COLUMN_IGNORED: "A hidden column of the workbook was ignored. Nothing in it reaches a rate line.",
  INGEST_HIDDEN_ROW_IGNORED: "A hidden data row was ignored. Nothing in it reaches a rate line.",
  INGEST_HIDDEN_SHEET_IGNORED: "A hidden sheet was ignored.",
  INGEST_TABLE_IGNORED: "A table or sheet with content was ignored.",
  INGEST_NOTE_IGNORED: "A note was ignored: a note never becomes a charge on its own.",
  INGEST_NOTE_WITH_AMOUNT: "An ignored note states an amount. The row is skipped: a note never becomes a charge on its own.",
  INGEST_FORMULA_CACHED: "A formula cell's cached value was used, as the mapping allows.",
  INGEST_BREAK_BLANK: "A blank weight-break cell: that break is read as not offered on its line.",
  INGEST_PLACE_UNVERIFIED: "A port code outside the curated list, with no UN/LOCODE list installed to check it.",
};
export const issueMeaning = (code: string): string => ISSUE_MEANING[code] ?? `${code}: see the import's report.`;

/** A few words for the inspector's tag; anything else is its severity. */
const ISSUE_TAG: Record<string, string> = {
  INGEST_HIDDEN_COLUMN_IGNORED: "hidden column",
  INGEST_HIDDEN_ROW_IGNORED: "hidden row",
  INGEST_HIDDEN_SHEET_IGNORED: "hidden sheet",
  INGEST_NOTE_WITH_AMOUNT: "note with amount",
  INGEST_NOTE_IGNORED: "note",
  INGEST_RATE_JUMP: "rate jump",
  INGEST_LANE_DROPPED: "lane dropped",
  INGEST_CHARGE_REMOVED: "charge removed",
  INGEST_CURRENCY_CHANGED: "currency changed",
  INGEST_UFN: "no end date",
  INGEST_UNKNOWN_PLACE: "unknown place",
  INGEST_UNPARSEABLE_CELL: "unreadable cell",
  INGEST_BREAK_BLANK: "blank break",
  INGEST_PLACE_UNVERIFIED: "unverified port",
};
export const issueTag = (code: string, severity: "warn" | "block"): string => ISSUE_TAG[code] ?? (severity === "block" ? "blocking" : "warning");

/** Codes that mean the file itself could not be read through the mapping. */
const READ_CODES = new Set([
  "INGEST_FILE_TYPE", "INGEST_FILE_SIGNATURE", "INGEST_FILE_TOO_BIG", "INGEST_TOO_LARGE", "INGEST_FILE_UNREADABLE",
  "INGEST_MAPPING_INVALID", "INGEST_MAPPING_MISMATCH",
]);

export type Tone = "wrn" | "dng" | "acc" | "pl";

/** The eyebrow tag over the file name: what the reviewer must still do, or what happened. */
export function importStanding(v: ImportView): { tone: Tone; text: string } {
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  switch (v.status) {
    case "activated":
      return { tone: "acc", text: "Activated" };
    case "superseded":
      return { tone: "pl", text: "Superseded" };
    case "rejected":
      return { tone: "dng", text: "Rejected" };
    case "draft":
      return { tone: "pl", text: "Draft" };
    case "blocked":
      return { tone: "dng", text: `Blocked · ${plural(v.facts.blocking_codes.length, "kind of issue", "kinds of issue")}` };
    default: {
      const n = v.facts.warning_codes.length;
      return n > 0 ? { tone: "wrn", text: `Needs ${plural(n, "acknowledgement", "acknowledgements")}` } : { tone: "acc", text: "Ready to activate" };
    }
  }
}

export interface SpineStep {
  key: "read" | "reconciled" | "diffed" | "review";
  label: string;
  state: "done" | "now" | "fail" | "wait";
}

/** The review's four steps, from what the report records. */
export function spineSteps(v: ImportView): SpineStep[] {
  const readFailed = v.facts.blocking_codes.some((c) => READ_CODES.has(c));
  const after = (ok: boolean): SpineStep["state"] => (readFailed ? "wait" : ok ? "done" : "fail");
  const review: SpineStep =
    v.status === "activated" || v.status === "superseded" ? { key: "review", label: "Activated", state: "done" }
    : v.status === "rejected" ? { key: "review", label: "Rejected", state: "fail" }
    : v.status === "blocked" ? { key: "review", label: "Resolve", state: "fail" }
    : v.status === "draft" ? { key: "review", label: "Review", state: "wait" }
    : { key: "review", label: v.facts.warning_codes.length > 0 ? "Acknowledge" : "Activate", state: "now" };
  return [
    { key: "read", label: "Read", state: readFailed ? "fail" : "done" },
    { key: "reconciled", label: "Reconciled", state: after(v.reconciliation !== null && v.reconciliation.balanced) },
    { key: "diffed", label: "Diffed against the active snapshot", state: after(v.diff !== null) },
    review,
  ];
}

export interface CarrierCard {
  mode: string;
  carrier: string;
  /** "rows 6–8" — the source rows its lines came from; null when unknown. */
  rows: string | null;
  charges: string;
  included: string | null;
  /** Every lane is new: no active snapshot held this carrier's lanes. */
  fresh: boolean;
  /** Equipment types across the carrier's lanes, before and after. */
  columns: string[];
  lanes: { origin: string; destination: string; status: "kept" | "added" | "dropped" | "changed"; dots: { code: string; state: "on" | "off" | "dropped" }[] }[];
}

/** One card per carrier from the diff's lane coverage — in sheet order (each carrier's first source row) — with each
 *  lane × equipment: in the new sheet, not offered, or dropped against the active snapshot. */
export function carrierCards(v: ImportView): CarrierCard[] {
  const cov = v.diff?.coverage ?? [];
  const keys: string[] = [];
  const by = new Map<string, typeof cov>();
  for (const c of cov) {
    const k = `${c.mode}\u0000${c.carrier}`;
    if (!by.has(k)) (keys.push(k), by.set(k, []));
    by.get(k)!.push(c);
  }
  const firstRow = (k: string) => {
    const [mode, carrier] = k.split("\u0000");
    return v.carriers.find((c) => c.mode === mode && c.carrier === carrier)?.first_row ?? Number.MAX_SAFE_INTEGER;
  };
  keys.sort((a, b) => firstRow(a) - firstRow(b));
  return keys.map((k) => {
    const lanes = by.get(k)!;
    const [mode, carrier] = [lanes[0]!.mode, lanes[0]!.carrier];
    const columns = [...new Set(lanes.flatMap((l) => [...l.before, ...l.after]))].sort(byEquipment);
    const info = v.carriers.find((c) => c.mode === mode && c.carrier === carrier);
    const rows = info?.first_row == null ? null : info.last_row == null || info.last_row === info.first_row ? `row ${info.first_row}` : `rows ${info.first_row}–${info.last_row}`;
    return {
      mode, carrier, rows,
      charges: info?.charges.join(" · ") ?? "",
      included: info && info.included.length > 0 ? `${info.included.join(" · ")} incl.` : null,
      fresh: lanes.every((l) => l.status === "added" && l.before.length === 0),
      columns,
      lanes: lanes.map((l) => ({
        origin: l.origin, destination: l.destination, status: l.status,
        dots: columns.map((code) => ({ code, state: l.after.includes(code) ? "on" : l.before.includes(code) ? "dropped" : "off" })),
      })),
    };
  });
}

/** "A" → 1, "AA" → 27. */
export const columnIndex = (col: string): number => [...col].reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0);
/** 1 → "A", 28 → "AB". */
export function columnName(n: number): string {
  let s = "";
  for (let x = n; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s;
  return s;
}

/** Where a cell sits: its sheet, column and row, with three columns either side and the rows around it — a positional
 *  sketch for the inspector (the sheet's contents are never read here). null for anything but one cell. */
export function cellNeighbourhood(ref: string | null): { sheet: string; col: string; row: number; cols: string[]; rows: number[] } | null {
  const m = ref ? /^(.+)!([A-Z]{1,3})(\d{1,7})$/.exec(ref) : null;
  if (!m) return null;
  const [sheet, col, row] = [m[1]!, m[2]!, Number(m[3])];
  const start = Math.max(1, columnIndex(col) - 3);
  const top = Math.max(1, row - 1);
  return { sheet, col, row, cols: Array.from({ length: 7 }, (_, i) => columnName(start + i)), rows: [top, top + 1, top + 2] };
}
