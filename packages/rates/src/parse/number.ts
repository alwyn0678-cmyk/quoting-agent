import { CURRENCIES, isCurrency, type Currency } from "../../../core/src/money/money.js";
import type { CellType } from "../read/grid.js";
import { ok, unparseable, type Parsed } from "./result.js";

/**
 * Numbers and money in the mapping's declared locale (research M4, M5): the decimal and thousands
 * separators are declared, never guessed, so "1.850,00" (pt/de) and "2,950" (en) each read one way only.
 * A stored number (an .xlsx number cell) ignores the locale — it is already a number — and is cut to
 * Excel's own 15 significant digits, which drops binary float noise. Amounts are non-negative decimal
 * strings as the tariff loader takes them (≤ 12 integer digits, ≤ 8 decimals).
 */

export interface NumberLocale {
  decimal: "." | ",";
  thousands: "," | "." | " " | "'" | "";
  /** Tokens removed before reading ("USD", "€"), as declared. */
  strip: readonly string[];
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
  const d = esc(locale.decimal);
  const grouped = locale.thousands === "" ? null : new RegExp(`^(\\d{1,3}(?:${esc(locale.thousands)}\\d{3})+)(?:${d}(\\d+))?$`);
  const plainRe = new RegExp(`^(\\d+)(?:${d}(\\d+))?$`);
  const m = plainRe.exec(t) ?? grouped?.exec(t) ?? null;
  if (!m) return unparseable(`'${text.trim()}' is not a number in the declared locale (decimal '${locale.decimal}', thousands '${locale.thousands}')`);
  return bounded(m[1]!.split(locale.thousands || "\u0000").join(""), m[2], text.trim());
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
  return n.ok ? ok({ amount: n.value, currency }) : unparseable(`'${t}' is not an amount in the declared locale`);
}

const AMOUNT_CODES = [...Object.keys(CURRENCIES), "AUD", "CAD", "CHF", "DKK", "SEK", "NOK", "PLN", "CZK", "HUF", "AED", "MYR", "THB", "KRW", "TWD", "MXN", "NZD"];
const AMOUNT = new RegExp(`(?:\\b(?:${AMOUNT_CODES.join("|")})|[€$£¥])\\s?\\d|\\d\\s?(?:(?:${AMOUNT_CODES.join("|")})\\b|[€$£¥])|\\d\\s?%`);

/** Whether a note states a price: a currency next to a number, or a percentage (research M12). */
export const statesAmount = (text: string): boolean => AMOUNT.test(text.replace(SPACES, " "));
