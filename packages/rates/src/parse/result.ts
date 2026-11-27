import type { IssueCode } from "../codes.js";

/** A parser's answer: a value, or the named code and a message saying what was read. */
export type Parsed<T> = { ok: true; value: T } | { ok: false; code: IssueCode; message: string };

export const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
export const fail = (code: IssueCode, message: string): { ok: false; code: IssueCode; message: string } => ({ ok: false, code, message });
export const unparseable = (message: string) => fail("INGEST_UNPARSEABLE_CELL", message);

/** Text compared as a person reads it: Unicode-normalised, trimmed, single-spaced, case-folded. */
export const norm = (s: string): string => s.normalize("NFC").replace(/[  ]/g, " ").trim().replace(/\s+/g, " ").toLowerCase();
