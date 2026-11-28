/**
 * The named outcomes of a rate import (research D6). Every problem the reader, the interpreter or the
 * activation checks find is one of these codes, with a message and — wherever there is one — the source
 * cell. `block` stops activation until the sheet or the mapping is fixed (or a reviewer supplies a value
 * the code names); `warn` needs a named person's acknowledgement before activation. Nothing is guessed
 * and nothing is dropped silently: a code is the only way a cell, row, column, sheet or note is left out.
 */

export const ISSUE_CODES = {
  // File checks — before the workbook is opened (D6 "B, file").
  INGEST_FILE_TYPE: { severity: "block", meaning: "not an .xlsx or .csv file, or a macro-enabled workbook" },
  INGEST_FILE_SIGNATURE: { severity: "block", meaning: "the bytes are not what the extension says" },
  INGEST_FILE_TOO_BIG: { severity: "block", meaning: "the file is over the upload size limit" },
  INGEST_TOO_LARGE: {
    severity: "block",
    meaning: "too much content: the package inflates past its cap, a range would expand past the sheet, "
      + "or too many sheets, rows or columns",
  },
  INGEST_FILE_UNREADABLE: { severity: "block", meaning: "the file could not be decoded" },
  INGEST_FORMULA_CELL: { severity: "block", meaning: "a formula cell is read; formulas are never evaluated" },
  // Mapping and data (D6 "B, mapping and data").
  INGEST_MAPPING_INVALID: { severity: "block", meaning: "the mapping spec does not validate" },
  INGEST_MAPPING_MISMATCH: { severity: "block", meaning: "the file does not have the layout the mapping describes" },
  INGEST_DATE_ORDER_UNDECLARED: { severity: "block", meaning: "a date whose day/month order the mapping does not declare" },
  INGEST_UNMAPPED_COLUMN: { severity: "block", meaning: "a column that is neither mapped nor ignored with a reason" },
  INGEST_UNPARSEABLE_CELL: { severity: "block", meaning: "a cell that does not parse as its column declares" },
  INGEST_NUMBER_AMBIGUOUS: {
    severity: "block",
    meaning: "a number whose only separator is followed by exactly three digits (\"2,950\", \"1.850\"), "
      + "and the mapping declares no numbers.three_digit_group",
  },
  INGEST_UNKNOWN_PLACE: { severity: "block", meaning: "a place that is not a code, an alias or a group (no fuzzy match)" },
  INGEST_UNKNOWN_CHARGE_CODE: { severity: "block", meaning: "a charge code outside the tenant's charge catalogue" },
  INGEST_SUBJECT_TO_UNRESOLVED: { severity: "block", meaning: "a charge the rate is subject to, with no amount or link" },
  INGEST_CONSTANT_SOURCE_CHANGED: {
    severity: "block",
    meaning: "the cell a mapping constant, subject-to charge or line constant was confirmed from no longer reads "
      + "as confirmed (or was never confirmed)",
  },
  INGEST_RANGE_SHARED_ENDPOINT: { severity: "block", meaning: "two ranges share an endpoint (20-25, 25-30)" },
  INGEST_CURRENCY_CONFLICT: { severity: "block", meaning: "the cell, column and header name different currencies" },
  INGEST_CURRENCY_MISSING: { severity: "block", meaning: "no currency for an amount (no cell, column, header or default)" },
  INGEST_DUPLICATE_IN_FILE: { severity: "block", meaning: "two rows give the same line key with overlapping validity" },
  // Validity and loader (D6 "B, validity and loader").
  INGEST_UFN: { severity: "block", meaning: "valid until further notice: a reviewer must type an end date" },
  INGEST_NO_VALIDITY: { severity: "block", meaning: "no validity date: the mapping or a reviewer must supply one" },
  INGEST_REVIEWER_VALID_TO: { severity: "block", meaning: "the reviewer's end date is not a date within the allowed span" },
  INGEST_ROW_RECONCILIATION: { severity: "block", meaning: "the row outcomes do not add up to the source rows" },
  INGEST_LOADER_ERROR: { severity: "block", meaning: "the canonical tariff fails the strict tariff loader" },
  INGEST_NO_LINES: { severity: "block", meaning: "the import produced no rate line (it would supersede the active snapshot with nothing)" },
  // Warnings: a named person acknowledges each before activation (D6 "W").
  INGEST_RATE_JUMP: { severity: "warn", meaning: "a rate moved more than the jump threshold (or off 0) against the active snapshot" },
  INGEST_LANE_DROPPED: {
    severity: "warn", meaning: "a lane of the active snapshot, or an equipment type of a lane, is not in the new one",
  },
  INGEST_CHARGE_REMOVED: { severity: "warn", meaning: "a charge of the active snapshot is missing from a line the new one still has" },
  INGEST_CURRENCY_CHANGED: { severity: "warn", meaning: "a charge of the active snapshot is in another currency in the new one" },
  INGEST_EXPIRED_ROWS: { severity: "warn", meaning: "rows already expired on the as-of date: reported, not imported" },
  INGEST_HIDDEN_COLUMN_IGNORED: { severity: "warn", meaning: "a hidden column was ignored" },
  INGEST_HIDDEN_ROW_IGNORED: { severity: "warn", meaning: "a hidden data row was ignored" },
  INGEST_HIDDEN_SHEET_IGNORED: { severity: "warn", meaning: "a hidden sheet was ignored" },
  INGEST_TABLE_IGNORED: { severity: "warn", meaning: "a table or sheet with content was ignored" },
  INGEST_NOTE_IGNORED: { severity: "warn", meaning: "a note was ignored" },
  INGEST_NOTE_WITH_AMOUNT: { severity: "warn", meaning: "an ignored note states an amount" },
  INGEST_FORMULA_CACHED: { severity: "warn", meaning: "a formula cell's cached value was used (mapping: formulas: cached)" },
  INGEST_BREAK_BLANK: { severity: "warn", meaning: "a blank weight-break cell: that break is read as not offered on its line" },
  INGEST_PLACE_UNVERIFIED: {
    severity: "warn",
    meaning: "a port code outside the curated list, and no UN/LOCODE list is installed to check it (npm run data:unlocode)",
  },
} as const satisfies Record<string, { severity: "block" | "warn"; meaning: string }>;

export type IssueCode = keyof typeof ISSUE_CODES;
export type Severity = "block" | "warn";

export interface Issue {
  code: IssueCode;
  severity: Severity;
  message: string;
  /** The source cell, "Sheet!B7", when the issue has one. */
  cell?: string;
}

export const severityOf = (code: IssueCode): Severity => ISSUE_CODES[code].severity;

export function issue(code: IssueCode, message: string, cell?: string): Issue {
  return cell === undefined ? { code, severity: severityOf(code), message } : { code, severity: severityOf(code), message, cell };
}
