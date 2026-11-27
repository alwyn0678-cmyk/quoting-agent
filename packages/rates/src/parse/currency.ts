import { isCurrency, type Currency } from "../../../core/src/money/money.js";
import { fail, ok, type Parsed } from "./result.js";

/**
 * Currency (research M4): an amount's currency can come from its own cell ("USD 10,000"), a currency
 * column, the column's header ("THC ZAR") or the sheet's default ("Währung: USD", the mapping). The most
 * specific source decides, the default only fills in, and specific sources that disagree are a conflict
 * — never a silent override.
 */

const SYMBOLS: Readonly<Record<string, Currency>> = { "€": "EUR", "£": "GBP" };

/** The one supported currency a text names ("Währung: USD", "rates in EUR"); none or several fails. */
export function currencyIn(text: string): Parsed<Currency> {
  const found = new Set<Currency>();
  for (const m of text.matchAll(/(?<![A-Za-z])[A-Z]{3}(?![A-Za-z])|[€£]/g)) {
    const c = SYMBOLS[m[0]] ?? m[0];
    if (isCurrency(c)) found.add(c);
  }
  if (found.size === 1) return ok([...found][0]!);
  if (found.size === 0) return fail("INGEST_CURRENCY_MISSING", `'${text.trim()}' names no supported currency`);
  return fail("INGEST_CURRENCY_CONFLICT", `'${text.trim()}' names ${[...found].join(" and ")}`);
}

export type CurrencyLevel = "cell" | "column" | "header" | "default";

export function pickCurrency(levels: Partial<Record<CurrencyLevel, Currency>>): Parsed<{ currency: Currency; from: CurrencyLevel }> {
  const specific = (["cell", "column", "header"] as const).flatMap((l) => (levels[l] ? [[l, levels[l]!] as const] : []));
  const distinct = new Set(specific.map(([, c]) => c));
  if (distinct.size > 1) return fail("INGEST_CURRENCY_CONFLICT", specific.map(([l, c]) => `${l} says ${c}`).join(", "));
  const [first] = specific;
  if (first) return ok({ currency: first[1], from: first[0] });
  if (levels.default) return ok({ currency: levels.default, from: "default" });
  return fail("INGEST_CURRENCY_MISSING", "no currency in the cell, a currency column, the header or the mapping default");
}
