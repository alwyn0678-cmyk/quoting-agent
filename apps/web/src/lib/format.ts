/**
 * Shared display formatting — the single source of truth for money, timestamps, escalation-reason and
 * rate-import issue labels, so every view renders identical text for the same data.
 */

/** EUR amount with en-US thousands grouping, e.g. "EUR 3,520". */
export const eur = (n: number) => `EUR ${n.toLocaleString("en-US")}`;

/** Minor-unit exponents (ISO 4217) for the v2 currency allowlist — mirrors packages/core money.ts
 *  CURRENCIES locally (apps/web carries no cross-package runtime dependency). */
const EXPONENTS: Record<string, number> = {
  EUR: 2, USD: 2, GBP: 2, CNY: 2, SGD: 2, ZAR: 2, BRL: 2, HKD: 2, INR: 2, JPY: 0,
};

/**
 * A v2 wire amount (minor units as a decimal string) rendered exactly with its currency, e.g.
 * ("2110950", "USD") -> "USD 21,109.50", ("1234567", "JPY") -> "JPY 1,234,567". Pure string
 * arithmetic — never a float. Returns null for a malformed amount or a currency outside the allowlist.
 */
export function minorMoney(minor: string, currency: string): string | null {
  if (!Object.hasOwn(EXPONENTS, currency) || !/^\d+$/.test(minor)) return null;
  const exp = EXPONENTS[currency]!;
  const digits = minor.replace(/^0+(?=\d)/, "").padStart(exp + 1, "0");
  const int = digits.slice(0, digits.length - exp).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return exp === 0 ? `${currency} ${int}` : `${currency} ${int}.${digits.slice(-exp)}`;
}

/** ISO timestamp rendered in UTC with an explicit suffix, e.g. "01/06/2026, 16:00:01 UTC". */
export const utc = (iso: string) => `${new Date(iso).toLocaleString("en-GB", { timeZone: "UTC" })} UTC`;

/** An open end (INGEST_UFN: valid_to null on a tariff head or a diff side): the reviewer gives the end
 *  date when activating (activate_rate_import, migration 0038). */
export const OPEN_END_LABEL = "until further notice — end date at activation";

/** A validity period, e.g. "2026-12-01 → 2027-02-28"; an open end reads as OPEN_END_LABEL. */
export const validity = (from: string, to: string | null) => `${from} → ${to ?? OPEN_END_LABEL}`;

/** Human-readable labels for every escalation reason code the agent can persist (mirrors
 *  packages/core reasons.ts ESCALATION_REASONS; a test asserts full coverage). */
export const REASON_LABELS: Record<string, string> = {
  missing_required_field: "Missing a required field",
  out_of_scope_lane: "Lane not in the rate card",
  out_of_scope_mode: "Transport mode not priced yet",
  out_of_scope_container: "Container type not priced on this lane",
  out_of_scope_service: "Service not priced yet",
  out_of_scope_cargo: "Cargo type not handled",
  conflicting_cargo: "Conflicting cargo details",
  request_too_large: "Request too large to process",
  rate_expired: "Rate card has expired",
  rate_not_yet_valid: "Rate card not valid yet",
  ambiguous_request: "Ambiguous request",
  tariff_config_error: "Tariff configuration error",
  pricing_capacity_exceeded: "Too many pricing combinations",
  fx_invalid: "Exchange rate data invalid",
  fx_missing_rate: "Exchange rate missing",
  model_refused: "Model declined the request",
  model_output_invalid: "Model output unusable",
  low_confidence: "Low extraction confidence",
  guard_violation: "Safety guard tripped — failed closed",
};

/** Label for an escalation reason; unknown codes fall back to the humanized code. */
export function reasonLabel(code: string): string {
  return REASON_LABELS[code] ?? code.replace(/_/g, " ");
}

/** Plain-English labels for every rate-import issue code (mirrors packages/rates codes.ts ISSUE_CODES,
 *  research D6; a test asserts full coverage). Blocking codes first, then the warnings. */
export const ISSUE_LABELS: Record<string, string> = {
  INGEST_FILE_TYPE: "Not an .xlsx or .csv file, or a macro workbook",
  INGEST_FILE_SIGNATURE: "File contents don't match its extension",
  INGEST_FILE_TOO_BIG: "File is over the size limit",
  INGEST_TOO_LARGE: "Too many sheets, rows or columns",
  INGEST_FILE_UNREADABLE: "File could not be read",
  INGEST_FORMULA_CELL: "Formula cell — formulas are never evaluated",
  INGEST_MAPPING_INVALID: "Mapping template is invalid",
  INGEST_MAPPING_MISMATCH: "File doesn't have the mapping's layout",
  INGEST_DATE_ORDER_UNDECLARED: "Date whose day/month order the mapping doesn't declare",
  INGEST_UNMAPPED_COLUMN: "Column neither mapped nor ignored with a reason",
  INGEST_UNPARSEABLE_CELL: "Cell doesn't parse as its column declares",
  INGEST_UNKNOWN_PLACE: "Unknown place — not a code, alias or group",
  INGEST_UNKNOWN_CHARGE_CODE: "Charge code not in the charge catalogue",
  INGEST_SUBJECT_TO_UNRESOLVED: "“Subject to” charge with no amount or link",
  INGEST_RANGE_SHARED_ENDPOINT: "Two ranges share an endpoint",
  INGEST_CURRENCY_CONFLICT: "Cell, column and header name different currencies",
  INGEST_CURRENCY_MISSING: "Amount with no currency",
  INGEST_DUPLICATE_IN_FILE: "Same line twice with overlapping validity",
  INGEST_UFN: "Valid until further notice — needs an end date",
  INGEST_NO_VALIDITY: "No validity dates",
  INGEST_REVIEWER_VALID_TO: "Reviewer's end date is outside the allowed span",
  INGEST_ROW_RECONCILIATION: "Row outcomes don't add up to the source rows",
  INGEST_LOADER_ERROR: "Tariff fails the strict tariff loader",
  INGEST_NO_LINES: "No rate lines — nothing to activate",
  INGEST_RATE_JUMP: "Rate moved more than the jump threshold",
  INGEST_LANE_DROPPED: "Lane of the active tariff is missing",
  INGEST_NUMBER_AMBIGUOUS: "Number could be a decimal or a thousands group — declare the format",
  INGEST_CONSTANT_SOURCE_CHANGED: "The note a confirmed charge comes from has changed — re-confirm the mapping",
  INGEST_CHARGE_REMOVED: "Charge in the active tariff is missing",
  INGEST_CURRENCY_CHANGED: "Currency changed for the same charge",
  INGEST_BREAK_BLANK: "Weight break left blank — treated as not offered",
  INGEST_PLACE_UNVERIFIED: "Port code not verified — no UN/LOCODE list installed",
  INGEST_EXPIRED_ROWS: "Rows already expired — reported, not imported",
  INGEST_HIDDEN_COLUMN_IGNORED: "Hidden column ignored",
  INGEST_HIDDEN_ROW_IGNORED: "Hidden row ignored",
  INGEST_HIDDEN_SHEET_IGNORED: "Hidden sheet ignored",
  INGEST_TABLE_IGNORED: "Table or sheet with content ignored",
  INGEST_NOTE_IGNORED: "Note ignored",
  INGEST_NOTE_WITH_AMOUNT: "Ignored note states an amount",
  INGEST_FORMULA_CACHED: "Formula's cached value used",
};

/** Label for a rate-import issue code; an unknown code reads as its humanized name ("INGEST_X_Y" → "X y"). */
export function issueLabel(code: string): string {
  if (Object.hasOwn(ISSUE_LABELS, code)) return ISSUE_LABELS[code]!;
  const words = code.replace(/^INGEST_/, "").replace(/_/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
