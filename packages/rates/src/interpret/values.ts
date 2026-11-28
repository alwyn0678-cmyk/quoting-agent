import type { Currency } from "../../../core/src/money/money.js";
import type { RateLineEnd } from "../../../core/src/tariff/model.js";
import type { IssueCode } from "../codes.js";
import type { DateOrder, Source } from "../mapping.js";
import { currencyIn, pickCurrency } from "../parse/currency.js";
import { parseDate } from "../parse/date.js";
import { parseMoney } from "../parse/number.js";
import { resolvePlace, unverifiedPlaces, type PlaceContext } from "../parse/place.js";
import { norm } from "../parse/result.js";
import { splitCell } from "../parse/split.js";
import type { Ctx, ReadCell } from "./context.js";
import type { Frame } from "./table.js";

/**
 * A row's values as the mapping declares them: carrier, line ends, validity and currencies, each from a
 * constant, a cell (optionally a pattern's capture) or the row's column. A value that fails says which
 * code and which cell, and the caller rejects the row with it.
 */

export type Val<T> = { ok: true; value: T } | { ok: false; code: IssueCode; message: string; ref: string };
const bad = (code: IssueCode, message: string, ref: string): { ok: false; code: IssueCode; message: string; ref: string } => ({ ok: false, code, message, ref });

/** Text that says a validity has no end (research M14). */
const UFN_TOKENS = new Set(["until further notice", "ufn", "bis auf weiteres", "bis auf widerruf"]);

export function sourceValue(ctx: Ctx, frame: Frame, src: Source, row: number | null, what: string): Val<ReadCell> {
  if ("const" in src) return { ok: true, value: { text: src.const, type: "string", ref: `mapping:${what}` } };
  if ("cell" in src) {
    const read = ctx.readAddress(src.cell, frame.sheet.name);
    if (!read.ok) return bad(read.code, read.message, read.ref);
    if (!src.pattern) return { ok: true, value: read.cell };
    const m = new RegExp(src.pattern, "u").exec(read.cell.text);
    if (!m) return bad("INGEST_MAPPING_MISMATCH", `${what}: '${read.cell.text.trim().slice(0, 80)}' does not match /${src.pattern}/`, read.cell.ref);
    return { ok: true, value: { ...read.cell, text: (m[1] ?? m[0]).trim(), type: "string" } };
  }
  const col = frame.roleCol(src.column);
  if (row === null || col === null) return bad("INGEST_MAPPING_INVALID", `${what} comes from column '${src.column}', which a ${frame.spec.layout} table cannot read per row`, frame.headerRef(1));
  const read = ctx.read(frame.sheet, row, col);
  return read.ok ? { ok: true, value: read.cell } : bad(read.code, read.message, read.ref);
}

export function carrierOf(ctx: Ctx, frame: Frame, row: number | null): Val<string> {
  const v = sourceValue(ctx, frame, frame.tariff.carrier!, row, "carrier");
  if (!v.ok) return v;
  const text = v.value.text.trim().replace(/\s+/g, " ");
  if (text === "" || text.length > 80) return bad("INGEST_UNPARSEABLE_CELL", text === "" ? "the carrier is blank" : "the carrier name is over 80 characters", v.value.ref);
  return { ok: true, value: text };
}

/** One end per value of the cell (split "LHR/LGW"), each resolved; the cell behind them. A port code nothing
 *  installed could check is said once for its cell (INGEST_PLACE_UNVERIFIED), and its row still maps. */
export function endsOf(ctx: Ctx, frame: Frame, role: "origin" | "destination", row: number | null, places: PlaceContext): Val<{ ends: RateLineEnd[]; ref: string }> {
  const declared = frame.spec.columns[role];
  const src: Source | undefined = declared ? { column: role } : frame.tariff[role];
  if (!src) return bad("INGEST_MAPPING_INVALID", `no ${role}: the table declares no ${role} column and the tariff no constant`, frame.headerRef(1));
  const v = sourceValue(ctx, frame, src, row, role);
  if (!v.ok) return v;
  const parts = declared?.split ? splitCell(v.value.text, declared.split) : { ok: true as const, value: [v.value.text] };
  if (!parts.ok) return bad(parts.code, parts.message, v.value.ref);
  const ends: RateLineEnd[] = [];
  const unverified: string[] = [];
  for (const p of parts.value) {
    const end = resolvePlace(p, places);
    if (!end.ok) return bad(end.code, end.message, v.value.ref);
    ends.push(end.value);
    if (end.unverified && "unlocode" in end.value) unverified.push(end.value.unlocode);
  }
  if (unverified.length > 0) ctx.addOnce("INGEST_PLACE_UNVERIFIED", unverifiedPlaces(unverified), v.value.ref);
  return { ok: true, value: { ends, ref: v.value.ref } };
}

function dateOrdersOf(frame: Frame, src: Source, what: string): Val<readonly DateOrder[]> {
  if ("const" in src) return { ok: true, value: [] };
  if ("cell" in src) return { ok: true, value: src.date ?? [] };
  const parse = frame.spec.columns[src.column]?.parse;
  if (parse && typeof parse === "object") return { ok: true, value: parse.date };
  return bad("INGEST_MAPPING_INVALID", `${what} column '${src.column}' must declare parse: { date: [...] }`, frame.headerRef(1));
}

export interface Validity {
  from: string;
  /** null = open-ended ("until further notice", INGEST_UFN): the line is emitted without an end date, and the
   *  reviewer's end date fills it at activation (the database's act, never the interpreter's). */
  to: string | null;
  cells: { from: string; to: string };
}

/** An open end compares after every date. */
export const endOf = (to: string | null): string => to ?? "9999-12-31";

export function validityOf(ctx: Ctx, frame: Frame, row: number | null): Val<Validity> {
  const spec = frame.tariff.validity;
  const at = (src: Source | undefined, what: "valid_from" | "valid_to"): Val<{ iso: string | null; ref: string }> => {
    const none = what === "valid_from" ? "no valid-from date" : "no end date";
    if (!src) return bad("INGEST_NO_VALIDITY", `${none}: the mapping declares no ${what}`, `${frame.sheet.name}!A${row ?? frame.spec.header_rows[0]}`);
    const v = sourceValue(ctx, frame, src, row, what);
    if (!v.ok) return v;
    if (v.value.text.trim() === "") return bad("INGEST_NO_VALIDITY", `${none}: the cell is blank`, v.value.ref);
    if (what === "valid_to" && UFN_TOKENS.has(norm(v.value.text))) {
      ctx.addOnce("INGEST_UFN", `'${v.value.text.trim()}': valid until further notice — the lines are kept open-ended, and a reviewer types the end date at activation`, v.value.ref);
      return { ok: true, value: { iso: null, ref: v.value.ref } };
    }
    const orders = dateOrdersOf(frame, src, what);
    if (!orders.ok) return orders;
    const d = parseDate(v.value.text, orders.value, v.value.type);
    return d.ok ? { ok: true, value: { iso: d.value, ref: v.value.ref } } : bad(d.code, d.message, v.value.ref);
  };
  const from = at(spec?.from, "valid_from");
  if (!from.ok) return from;
  const to = at(spec?.to, "valid_to");
  if (!to.ok) return to;
  const start = from.value.iso!; // a start is never open: UFN is an end-date token
  if (to.value.iso !== null && start > to.value.iso) return bad("INGEST_UNPARSEABLE_CELL", `valid to ${to.value.iso} is before valid from ${start}`, to.value.ref);
  return { ok: true, value: { from: start, to: to.value.iso, cells: { from: from.value.ref, to: to.value.ref } } };
}

/** The table's default currency (a constant or a cell such as "Währung: USD"); its failure is reported once. */
export function defaultCurrencyOf(ctx: Ctx, frame: Frame): Currency | undefined {
  const src = frame.tariff.currency;
  if (!src || "column" in src) return undefined;
  const v = sourceValue(ctx, frame, src, null, "currency");
  if (!v.ok) {
    ctx.addOnce(v.code, v.message, v.ref);
    return undefined;
  }
  const c = currencyIn(v.value.text);
  if (!c.ok) {
    ctx.addOnce(c.code, `the default currency: ${c.message}`, v.value.ref);
    return undefined;
  }
  return c.value;
}

/** A row's currency column, when the table declares one; blank = none. */
export function rowCurrencyOf(ctx: Ctx, frame: Frame, row: number): Val<Currency | undefined> {
  const col = frame.spec.columns.currency ? frame.roleCol("currency") : null;
  if (col === null) return { ok: true, value: undefined };
  const read = ctx.read(frame.sheet, row, col);
  if (!read.ok) return bad(read.code, read.message, read.ref);
  if (read.cell.text.trim() === "") return { ok: true, value: undefined };
  const c = currencyIn(read.cell.text);
  return c.ok ? { ok: true, value: c.value } : bad(c.code, c.message, read.cell.ref);
}

/** An included column's names ("BAF, THC origem") → the declared charge codes; a name not declared rejects the row. */
export function includedOf(spec: { split: string; codes: Readonly<Record<string, string>> }, cell: Val<ReadCell>): Val<string[]> {
  if (!cell.ok) return cell;
  const text = cell.value.text.trim();
  const codes: string[] = [];
  for (const name of text.split(spec.split).map(norm).filter((p) => p !== "")) {
    const hit = Object.entries(spec.codes).find(([k]) => norm(k) === name);
    if (!hit) return bad("INGEST_UNPARSEABLE_CELL", `'${name}' in '${text.slice(0, 80)}' is not a declared included charge`, cell.value.ref);
    if (!codes.includes(hit[1])) codes.push(hit[1]);
  }
  return { ok: true, value: codes };
}

export interface Amount {
  amount: string;
  currency: Currency;
}

/** An amount cell read in the declared locale, its currency by precedence (cell > column > header > default). */
export function amountOf(ctx: Ctx, cell: ReadCell, levels: { column?: Currency; header?: Currency; default?: Currency }): Val<Amount> {
  const m = parseMoney(cell.text, ctx.mapping.numbers, cell.type);
  if (!m.ok) return bad(m.code, m.message, cell.ref);
  const c = pickCurrency({ cell: m.value.currency ?? undefined, ...levels });
  if (!c.ok) return bad(c.code, c.message, cell.ref);
  return { ok: true, value: { amount: m.value.amount, currency: c.value.currency } };
}
