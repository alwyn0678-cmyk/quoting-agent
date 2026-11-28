import { Dec } from "../../../core/src/money/dec.js";
import { CURRENCIES, isCurrency, type Currency } from "../../../core/src/money/money.js";
import type { CellType } from "../read/grid.js";
import { fail, ok, unparseable, type Parsed } from "./result.js";

/**
 * Numbers and money in the mapping's declared locale (research M4, M5): the decimal and thousands
 * separators are declared, never guessed, so "1.850,00" (pt/de) reads one way only. A value whose only
 * separator is followed by exactly three digits ("2,950", "1.850") reads two ways — 2.950 or 2950 — so it
 * is INGEST_NUMBER_AMBIGUOUS unless the mapping declares `three_digit_group`: what such a separator is in
 * this layout, accepted only where the declared locale gives the separator that role (ASSUMPTIONS.md O13).
 * A stored number (an .xlsx number cell) ignores the locale — it is already a number — and is cut to
 * Excel's own 15 significant digits, which drops binary float noise. Amounts are non-negative decimal
 * strings as the tariff loader takes them (≤ 12 integer digits, ≤ 8 decimals).
 */

export interface NumberLocale {
  decimal: "." | ",";
  thousands: "," | "." | " " | "'" | "";
  /** Tokens removed before reading ("USD", "€"), as declared. */
  strip: readonly string[];
  /** What a lone separator before exactly three digits is in this layout; undeclared, such a value is ambiguous. */
  three_digit_group?: "decimal" | "thousands" | undefined;
}

/** "2,950", "1.850": one separator, exactly three digits after it. */
const LONE_GROUP = /^(\d+)([.,])(\d{3})$/;
const AMBIGUOUS = "INGEST_NUMBER_AMBIGUOUS";

/** The ambiguity failure, unless the declared group role is the one the locale gives this separator. */
function ambiguity(t: string, locale: NumberLocale): Parsed<never> | null {
  const m = LONE_GROUP.exec(t);
  if (!m) return null;
  const [, int, sep, frac] = m as unknown as [string, string, string, string];
  const role = sep === locale.decimal ? "decimal" : sep === locale.thousands ? "thousands" : null;
  if (role === null || role === locale.three_digit_group) return null;
  const readings = `'${t}' reads as ${int}.${frac} or as ${int}${frac}`;
  const why = locale.three_digit_group === undefined
    ? "the mapping declares no numbers.three_digit_group (decimal or thousands)"
    : `the mapping declares a lone separator before three digits ${locale.three_digit_group}, and '${sep}' is the declared ${role} mark`;
  return fail(AMBIGUOUS, `${readings}: ${why}`);
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const SPACES = /[  ]/g;

function bounded(int: string, frac: string | undefined, raw: string): Parsed<string> {
  if (int.replace(/^0+(?=\d)/, "").length > 12) return unparseable(`'${raw}' has more than 12 integer digits`);
  if (frac !== undefined && frac.length > 8) return unparseable(`'${raw}' has more than 8 decimals`);
  return ok(frac === undefined ? int : `${int}.${frac}`);
}

/** A stored number's text (JS spelling) as a decimal string. */
function storedNumber(text: string): Parsed<string> {
  const n = Number(text);
  if (!/^\d+(\.\d+)?$/.test(text) || !Number.isFinite(n)) return unparseable(`'${text}' is not a non-negative plain number`);
  const p = n.toPrecision(15);
  if (/e/i.test(p)) return unparseable(`'${text}' is out of range`);
  const trimmed = p.includes(".") ? p.replace(/0+$/, "").replace(/\.$/, "") : p;
  const [int, frac] = trimmed.split(".");
  return bounded(int!, frac, text);
}

export function parseDecimal(text: string, locale: NumberLocale, typed?: CellType): Parsed<string> {
  if (typed === "number") return storedNumber(text.trim());
  let t = text.replace(SPACES, " ");
  for (const s of locale.strip) t = t.split(s).join(" ");
  t = t.trim();
  const ambiguous = ambiguity(t, locale);
  if (ambiguous) return ambiguous;
  const d = esc(locale.decimal);
  const grouped = locale.thousands === "" ? null : new RegExp(`^(\\d{1,3}(?:${esc(locale.thousands)}\\d{3})+)(?:${d}(\\d+))?$`);
  const plainRe = new RegExp(`^(\\d+)(?:${d}(\\d+))?$`);
  const m = plainRe.exec(t) ?? grouped?.exec(t) ?? null;
  if (!m) {
    const declared = `decimal '${locale.decimal}', thousands '${locale.thousands}'`;
    return unparseable(`'${text.trim()}' is not a number in the declared locale (${declared})`);
  }
  return bounded(m[1]!.split(locale.thousands || "\u0000").join(""), m[2], text.trim());
}

/**
 * A percentage as written ("8,2", "8,2 %", "12%") → its fraction ("0.082"), exactly (a PCT_OF rate). A stored
 * number is refused: Excel stores a cell shown as "8,2 %" as 0.082 and one typed 8,2 as 8.2, and the grid
 * does not keep the cell's format — so the two cannot be told apart (fail closed; ASSUMPTIONS.md O2).
 */
export function parsePercent(text: string, locale: NumberLocale, typed?: CellType): Parsed<string> {
  if (typed === "number") {
    const why = `write it as text ("8,2" or "8,2 %"), since Excel stores 8,2 % as 0.082`;
    return unparseable(`'${text.trim()}' is a stored number in a percent column: ${why}`);
  }
  const n = parseDecimal(text.replace(/\s*%\s*$/, ""), { ...locale, strip: [] });
  if (!n.ok) return n.code === AMBIGUOUS ? n : unparseable(`'${text.trim()}' is not a percentage in the declared locale`);
  const d = Dec.parse(n.value);
  return ok(Dec.of(d.coef, d.scale + 2).toString());
}

const SYMBOLS: Readonly<Record<string, Currency>> = { "€": "EUR", "£": "GBP" };

/** An amount with an optional leading or trailing currency ("USD 10,000", "2.950,00 EUR", "€ 30,57"). */
export function parseMoney(text: string, locale: NumberLocale, typed?: CellType): Parsed<{ amount: string; currency: Currency | null }> {
  if (typed === "number") {
    const n = parseDecimal(text, locale, typed);
    return n.ok ? ok({ amount: n.value, currency: null }) : n;
  }
  const t = text.replace(SPACES, " ").trim();
  const m = /^([A-Z]{3}|[€£])\s*(.+)$/.exec(t) ?? /^(.+?)\s*([A-Z]{3}|[€£])$/.exec(t);
  let currency: Currency | null = null;
  let rest = t;
  if (m) {
    const [code, amount] = /^[A-Z]{3}$|^[€£]$/.test(m[1]!) ? [m[1]!, m[2]!] : [m[2]!, m[1]!];
    const c = SYMBOLS[code] ?? code;
    if (!isCurrency(c)) return unparseable(`'${t}': ${code} is not a supported currency (${Object.keys(CURRENCIES).join(", ")})`);
    currency = c;
    rest = amount;
  }
  const n = parseDecimal(rest, locale);
  if (!n.ok) return n.code === AMBIGUOUS ? n : unparseable(`'${t}' is not an amount in the declared locale`);
  return ok({ amount: n.value, currency });
}

const AMOUNT_CODES = [
  ...Object.keys(CURRENCIES),
  "AUD", "CAD", "CHF", "DKK", "SEK", "NOK", "PLN", "CZK", "HUF", "AED", "MYR", "THB", "KRW", "TWD", "MXN", "NZD",
];
const CODES = AMOUNT_CODES.join("|");
const AMOUNT = new RegExp(`(?:\\b(?:${CODES})|[€$£¥])\\s?\\d|\\d\\s?(?:(?:${CODES})\\b|[€$£¥])|\\d\\s?%`);

/** Whether a note states a price: a currency next to a number, or a percentage (research M12). */
export const statesAmount = (text: string): boolean => AMOUNT.test(text.replace(SPACES, " "));
