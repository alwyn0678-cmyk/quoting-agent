import { Dec } from "../../core/src/money/dec.js";
import { loadTariff, type TariffWire } from "../../core/src/tariff/model.js";
import { addDays, isIsoDate } from "../../core/src/time/dates.js";
import { ISSUE_CODES, issue, type Issue, type IssueCode } from "./codes.js";
import type { DiffReport } from "./diff.js";
import type { InterpretResult } from "./interpret.js";
import { closeTariff, isOpenEnded, type ImportTariff } from "./tariff.js";

/**
 * Activation checks (research D6). Every code is blocking or a warning: an import with any blocking
 * issue cannot be activated; one with warnings can be once a named person has acknowledged each warning
 * code; an import that produced no rate line can never be activated (it would supersede the active
 * snapshot with nothing). The diff adds its warnings (`diffWarnings`): a rate that moved more than
 * RATE_JUMP_PCT % (or off 0) against the same key of the active snapshot, a currency change, a charge removed
 * from a kept line, and a lane — or a lane's equipment type — of the active snapshot that the import drops. The
 * import stores ONE complete issue list (`importIssues`): the interpreter's, the diff's warnings and
 * INGEST_NO_LINES — so the database's status (blocked unless every issue is a warning) is the one shown here.
 * A reviewer's end date closes an open-ended ("until further notice", INGEST_UFN) import, and only that
 * (never INGEST_NO_VALIDITY: a missing start comes from the mapping): at most MAX_REVIEWER_SPAN_DAYS after the
 * tariff's valid_from (the minimum over its lines), as the activation RPC measures it. The database applies
 * it at activation; `previewReviewerValidTo` shows what that activation would produce and is never stored.
 * Both thresholds are INVENTED (research O2; ASSUMPTIONS.md M13, M14).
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
  const refuse = (why: string): Issue => issue("INGEST_REVIEWER_VALID_TO", `the reviewer's end date ${why}`, REVIEWER_CELL);
  if (!isIsoDate(validTo)) return refuse(`'${validTo}' is not a calendar date (YYYY-MM-DD)`);
  if (validTo < validFrom) return refuse(`${validTo} is before the validity's start ${validFrom}`);
  const last = addDays(validFrom, MAX_REVIEWER_SPAN_DAYS);
  if (validTo > last) return refuse(`${validTo} is more than ${MAX_REVIEWER_SPAN_DAYS} days after ${validFrom} (at most ${last})`);
  return null;
}

/**
 * The diff's warnings, each a change a named person acknowledges (research D6 "W"; ASSUMPTIONS.md M13, O14):
 *  - INGEST_RATE_JUMP: an amount that moved more than the threshold, or from 0 to non-zero (no Δ% exists);
 *  - INGEST_CURRENCY_CHANGED: the same key in another currency (its amounts have no Δ);
 *  - INGEST_CHARGE_REMOVED: a charge of the active snapshot missing from a line this import still has;
 *  - INGEST_LANE_DROPPED: a lane this import drops, or an equipment type it drops from a kept lane (a line
 *    gone, so its charges are this warning's, not CHARGE_REMOVED's).
 * Each cites the new side's cell where there is one.
 */
export function diffWarnings(diff: DiffReport): Issue[] {
  const out: Issue[] = [];
  const limit = Dec.parse(RATE_JUMP_PCT);
  const kept = new Map(diff.coverage.map((l) => [laneKey(l), new Set(l.after)]));
  for (const r of diff.rows) {
    if (r.bucket === "REMOVED") {
      const lineKept = kept.get(laneKey(r.key))?.has(r.key.equipment || "*") ?? false;
      const why = `${r.key_text}: ${r.old!.amount} in the active snapshot (${r.old!.source}) is not in this import`;
      if (lineKept) out.push(issue("INGEST_CHARGE_REMOVED", why));
      continue;
    }
    if (r.bucket !== "CHANGED") continue;
    for (const c of r.changes) {
      if (c.field === "currency") {
        const why = `${r.key_text}: currency ${c.old} → ${c.new} (${r.old!.amount} → ${r.new!.amount})`;
        out.push(issue("INGEST_CURRENCY_CHANGED", why, r.new!.source));
        continue;
      }
      if (c.delta === null || c.old === null || c.new === null) continue;
      if (c.delta_pct === null) {
        // Δ% has no base when the old amount is 0: any non-zero amount now is a jump.
        if (Dec.parse(c.old).isZero() && !Dec.parse(c.new).isZero()) {
          out.push(issue("INGEST_RATE_JUMP", `${r.key_text}: ${c.field} ${c.old} → ${c.new} (from 0)`, r.new!.source));
        }
        continue;
      }
      const p = Dec.parse(c.delta_pct);
      if ((p.isNegative() ? p.neg() : p).cmp(limit) > 0) {
        const why = `${r.key_text}: ${c.field} ${c.old} → ${c.new} (${c.delta_pct} %, over ${RATE_JUMP_PCT} %)`;
        out.push(issue("INGEST_RATE_JUMP", why, r.new!.source));
      }
    }
  }
  for (const l of diff.coverage) {
    const lane = `${l.mode} · ${l.carrier} · ${l.origin} → ${l.destination}`;
    if (l.status === "dropped") {
      out.push(issue("INGEST_LANE_DROPPED", `${lane} (${l.before.join(", ")}) is in the active snapshot and not in this import`));
    }
    const dropped = l.status === "changed" ? l.before.filter((e) => !l.after.includes(e)) : [];
    if (dropped.length > 0) {
      const why = `${lane} drops ${dropped.join(", ")} (the active snapshot has ${l.before.join(", ")}; this import ${l.after.join(", ")})`;
      out.push(issue("INGEST_LANE_DROPPED", why));
    }
  }
  return out;
}

const laneKey = (l: { mode: string; carrier: string; origin: string; destination: string }): string =>
  [l.mode, l.carrier, l.origin, l.destination].join("\u0000");

export interface ActivationReport {
  status: "blocked" | "needs_acknowledgement" | "ready";
  blocking: Issue[];
  warnings: Issue[];
  /** Warning codes still to be acknowledged by a named person. */
  unacknowledged: IssueCode[];
}

/** Every issue an import stores: the interpreter's, the diff's warnings against the previous snapshot, and
 *  INGEST_NO_LINES when it produced no rate line. */
export function importIssues(result: Pick<InterpretResult, "issues" | "tariffs">, diff: DiffReport | null): Issue[] {
  const all = [...result.issues, ...(diff ? diffWarnings(diff) : [])];
  if (result.tariffs.length === 0) all.push(issue("INGEST_NO_LINES", "the import produced no rate line, so there is nothing to activate"));
  return all;
}

/** The activation state of a stored issue list and the acknowledged warning codes. */
export function activationOf(all: readonly Issue[], acknowledged: readonly IssueCode[] = []): ActivationReport {
  const blocking = all.filter((i) => i.severity === "block");
  const warnings = all.filter((i) => i.severity === "warn");
  const unacknowledged = [...new Set(warnings.map((w) => w.code))].filter((c) => !acknowledged.includes(c)).sort();
  const status = blocking.length > 0 ? "blocked" : unacknowledged.length > 0 ? "needs_acknowledgement" : "ready";
  return { status, blocking, warnings, unacknowledged };
}

/** The import's activation state: its issues, the diff's warnings and the acknowledged warning codes. */
export function activationReport(
  result: InterpretResult, diff: DiffReport | null, acknowledged: readonly IssueCode[] = [],
): ActivationReport {
  return activationOf(importIssues(result, diff), acknowledged);
}

export interface ReviewerPreview {
  /** The reviewer's end date as typed. */
  valid_to: string;
  /** The tariffs as activation would store them (each open end filled), or none when the date is refused. */
  tariffs: TariffWire[];
  /** The stored issues without INGEST_UFN, plus the date's refusal or any loader error of a closed tariff. */
  issues: Issue[];
  activation: ActivationReport;
}

/**
 * What activation under a reviewer's end date would produce (research D6; the activation RPC's rule): the
 * date resolves INGEST_UFN only — an import without it is refused — and must lie within each open tariff's
 * valid_from … valid_from + MAX_REVIEWER_SPAN_DAYS; it fills the tariff's and every open line's end, and the
 * closed tariff must pass the strict loader. A preview: never stored, never activation itself.
 */
export function previewReviewerValidTo(
  tariffs: readonly ImportTariff[], stored: readonly Issue[], validTo: string, acknowledged: readonly IssueCode[] = [],
): ReviewerPreview {
  const refuse = (i: Issue): ReviewerPreview => {
    const issues = [...stored, i];
    return { valid_to: validTo, tariffs: [], issues, activation: activationOf(issues, acknowledged) };
  };
  if (!stored.some((i) => i.code === "INGEST_UFN")) {
    const why = "a reviewer's end date resolves INGEST_UFN only, and this import states its validity";
    return refuse(issue("INGEST_REVIEWER_VALID_TO", why, REVIEWER_CELL));
  }
  const issues = stored.filter((i) => i.code !== "INGEST_UFN");
  const closed: TariffWire[] = [];
  for (const t of tariffs) {
    if (isOpenEnded(t)) {
      const refused = checkReviewerValidTo(t.valid_from, validTo);
      if (refused) return refuse({ ...refused, message: `tariff '${t.id}': ${refused.message}` });
    }
    const c = closeTariff(t, validTo);
    const loaded = loadTariff(c);
    if (!loaded.ok) {
      issues.push(...loaded.errors.map((e) => issue("INGEST_LOADER_ERROR", `tariff '${t.id}' closed on ${validTo}: ${e}`, REVIEWER_CELL)));
    }
    closed.push(c);
  }
  return { valid_to: validTo, tariffs: closed, issues, activation: activationOf(issues, acknowledged) };
}
