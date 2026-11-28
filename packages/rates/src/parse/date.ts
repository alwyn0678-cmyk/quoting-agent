import { isIsoDate } from "../../../core/src/time/dates.js";
import type { DateOrder } from "../mapping.js";
import type { CellType } from "../read/grid.js";
import { fail, ok, unparseable, type Parsed } from "./result.js";

/**
 * Dates (research M8): ISO and month-name dates ("01-Dec-2026", "1st January 2026") read on their own; a
 * numeric day/month date reads only in the order the mapping declares (one per column) — "01/12/2026" is
 * never guessed; an Excel serial number only when the mapping declares `excel_serial` (the 1900 system,
 * as Excel writes it). A serial outside 2000–2099 or with a time part is refused: it is more likely a
 * price in the wrong column than a rate validity (ASSUMPTIONS.md M5).
 */

const MONTHS: Readonly<Record<string, number>> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
  aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
const pad = (n: number) => String(n).padStart(2, "0");

function iso(y: number, m: number, d: number, raw: string): Parsed<string> {
  const s = `${y}-${pad(m)}-${pad(d)}`;
  return isIsoDate(s) ? ok(s) : unparseable(`'${raw}' is not a calendar date`);
}

/** Excel serials of 2000-01-01 and 2099-12-31 (1900 date system). */
const SERIAL_2000 = 36_526;
const SERIAL_2099 = 73_050;

function fromSerial(text: string, raw: string): Parsed<string> {
  if (!/^\d+$/.test(text)) return unparseable(`'${raw}' is not a whole-day Excel serial (it has a time part or is not a number)`);
  const n = Number(text);
  // Checked before any Date is built: a huge serial (123456789) is past what a Date can hold (a RangeError).
  if (!Number.isSafeInteger(n) || n < SERIAL_2000 || n > SERIAL_2099) return unparseable(`Excel serial ${text} is outside 2000–2099`);
  // Excel counts 1900-02-29, which never existed: serials from 61 are days since 1899-12-30.
  const day = n >= 61 ? n - 25_569 : n - 25_568;
  return ok(new Date(day * 86_400_000).toISOString().slice(0, 10));
}

export function parseDate(text: string, orders: readonly DateOrder[], typed?: CellType): Parsed<string> {
  const raw = text.trim();
  if (typed === "date") return isIsoDate(raw) ? ok(raw) : unparseable(`'${raw}' is not a calendar date`);
  if (typed === "number" || /^\d+(\.\d+)?$/.test(raw)) {
    if (!orders.includes("excel_serial")) return fail("INGEST_DATE_ORDER_UNDECLARED", `'${raw}' is an Excel serial date, and the mapping does not declare excel_serial`);
    return fromSerial(raw, raw);
  }
  const isoM = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (isoM) return iso(Number(isoM[1]), Number(isoM[2]), Number(isoM[3]), raw);
  const dayFirst = /^(\d{1,2})(?:st|nd|rd|th)?[\s./-]+([A-Za-z]{3,9})\.?[\s./,-]+(\d{4})$/.exec(raw);
  const monthFirst = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/.exec(raw);
  const named = dayFirst ? { d: dayFirst[1]!, m: dayFirst[2]!, y: dayFirst[3]! } : monthFirst ? { d: monthFirst[2]!, m: monthFirst[1]!, y: monthFirst[3]! } : null;
  if (named) {
    const month = MONTHS[named.m.toLowerCase()];
    return month ? iso(Number(named.y), month, Number(named.d), raw) : unparseable(`'${raw}': '${named.m}' is not an English month name`);
  }
  const num = /^(\d{1,4})[./-](\d{1,2})[./-](\d{1,4})$/.exec(raw);
  if (!num) return unparseable(`'${raw}' is not a date`);
  const order = orders.find((o) => o !== "excel_serial");
  if (!order) return fail("INGEST_DATE_ORDER_UNDECLARED", `'${raw}' could be read day-first or month-first, and the mapping declares no order`);
  const [a, b, c] = [num[1]!, num[2]!, num[3]!];
  const parts = order === "YMD" ? { y: a, m: b, d: c } : order === "DMY" ? { d: a, m: b, y: c } : { m: a, d: b, y: c };
  if (parts.y.length !== 4) return unparseable(`'${raw}' does not have a four-digit year in ${order} order`);
  return iso(Number(parts.y), Number(parts.m), Number(parts.d), raw);
}
