import { Dec } from "../../core/src/money/dec.js";
import { addDays, isIsoDate } from "../../core/src/time/dates.js";
import { ISSUE_CODES, issue, type Issue, type IssueCode } from "./codes.js";
import type { DiffReport } from "./diff.js";
import type { InterpretResult } from "./interpret.js";

/**
 * Activation checks (research D6). Every code is blocking or a warning: an import with any blocking
 * issue cannot be activated; one with warnings can be once a named person has acknowledged each warning
 * code; an import that produced no rate line can never be activated (it would supersede the active
 * snapshot with nothing). The diff adds two warnings: a rate that moved more than RATE_JUMP_PCT % against
 * the same key of the active snapshot, and a lane of the active snapshot that the import drops. A reviewer
 * may type the end date of an open-ended ("until further notice") or end-less validity: at most
 * MAX_REVIEWER_SPAN_DAYS after its start, stored as theirs. Both thresholds are INVENTED (research O2;
 * ASSUMPTIONS.md M13, M14).
 */

/** |Δ%| above this against the active snapshot needs acknowledging. */
export const RATE_JUMP_PCT = "25";
/** A reviewer's end date is at most this many days after the validity's start. */
export const MAX_REVIEWER_SPAN_DAYS = 400;

const codes = Object.keys(ISSUE_CODES) as IssueCode[];
export const BLOCKING_CODES: readonly IssueCode[] = codes.filter((c) => ISSUE_CODES[c].severity === "block");
export const WARNING_CODES: readonly IssueCode[] = codes.filter((c) => ISSUE_CODES[c].severity === "warn");

/** Where a reviewer's end date is cited: it is theirs, not a cell's. */
export const REVIEWER_CELL = "reviewer:valid_to";

/** Why a reviewer's end date cannot close a validity starting `validFrom`, or null when it can. */
export function checkReviewerValidTo(validFrom: string, validTo: string): Issue | null {
  if (!isIsoDate(validTo)) return issue("INGEST_REVIEWER_VALID_TO", `the reviewer's end date '${validTo}' is not a calendar date (YYYY-MM-DD)`, REVIEWER_CELL);
  if (validTo < validFrom) return issue("INGEST_REVIEWER_VALID_TO", `the reviewer's end date ${validTo} is before the validity's start ${validFrom}`, REVIEWER_CELL);
  const last = addDays(validFrom, MAX_REVIEWER_SPAN_DAYS);
  if (validTo > last) return issue("INGEST_REVIEWER_VALID_TO", `the reviewer's end date ${validTo} is more than ${MAX_REVIEWER_SPAN_DAYS} days after ${validFrom} (at most ${last})`, REVIEWER_CELL);
  return null;
}

/** The diff's warnings: rate jumps over the threshold and dropped lanes, each with its cell. */
export function diffWarnings(diff: DiffReport): Issue[] {
  const out: Issue[] = [];
  const limit = Dec.parse(RATE_JUMP_PCT);
  for (const r of diff.rows) {
    if (r.bucket !== "CHANGED") continue;
    for (const c of r.changes) {
      if (c.delta_pct === null) continue;
      const p = Dec.parse(c.delta_pct);
      if ((p.isNegative() ? p.neg() : p).cmp(limit) > 0) {
        out.push(issue("INGEST_RATE_JUMP", `${r.key_text}: ${c.field} ${c.old} → ${c.new} (${c.delta_pct} %, over ${RATE_JUMP_PCT} %)`, r.new!.source));
      }
    }
  }
  for (const l of diff.coverage) {
    if (l.status === "dropped") out.push(issue("INGEST_LANE_DROPPED", `${l.mode} · ${l.carrier} · ${l.origin} → ${l.destination} (${l.before.join(", ")}) is in the active snapshot and not in this import`));
  }
  return out;
}

export interface ActivationReport {
  status: "blocked" | "needs_acknowledgement" | "ready";
  blocking: Issue[];
  warnings: Issue[];
  /** Warning codes still to be acknowledged by a named person. */
  unacknowledged: IssueCode[];
}

/** The import's activation state: its issues, the diff's warnings and the acknowledged warning codes. */
export function activationReport(result: InterpretResult, diff: DiffReport | null, acknowledged: readonly IssueCode[] = []): ActivationReport {
  const all = [...result.issues, ...(diff ? diffWarnings(diff) : [])];
  if (result.tariffs.length === 0) all.push(issue("INGEST_NO_LINES", "the import produced no rate line, so there is nothing to activate"));
  const blocking = all.filter((i) => i.severity === "block");
  const warnings = all.filter((i) => i.severity === "warn");
  const unacknowledged = [...new Set(warnings.map((w) => w.code))].filter((c) => !acknowledged.includes(c)).sort();
  const status = blocking.length > 0 ? "blocked" : unacknowledged.length > 0 ? "needs_acknowledgement" : "ready";
  return { status, blocking, warnings, unacknowledged };
}
