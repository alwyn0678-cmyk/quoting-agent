import { Dec } from "../../../core/src/money/dec.js";
import { isCurrency, type Currency } from "../../../core/src/money/money.js";
import type { IsoType } from "../../../core/src/places/equipment.js";
import type { ChargeWire, RateLineEnd } from "../../../core/src/tariff/model.js";
import type { IssueCode } from "../codes.js";
import type { ChargeTemplate, TableSpec } from "../mapping.js";
import { parseEquipment } from "../parse/equipment.js";
import { parseDecimal, parsePercent } from "../parse/number.js";
import type { PlaceContext } from "../parse/place.js";
import { parseRange, sharedEndpoints } from "../parse/range.js";
import { valueState, type ValueState } from "../parse/token.js";
import type { Ctx, ReadCell } from "./context.js";
import type { ChargeDraft, LineDraft, RowOutcome } from "./draft.js";
import { checkColumns, skipReason, type Frame } from "./table.js";
import {
  amountOf, carrierOf, defaultCurrencyOf, endsOf, includedOf, rowCurrencyOf, validityOf, type Val, type Validity,
} from "./values.js";

/**
 * The row layout: each data row is one carrier offer for one lane and becomes one line per offered
 * freight cell — per equipment column (unpivot), or one freight column (LCL, FTL, FCL with an equipment
 * column), or the air N/M/Q-break columns, or the road band columns across the header (G08) — times each
 * value of a split end cell ("LHR/LGW"). Charge columns add their charge to the lines they apply to (by
 * equipment; a PCT_OF column's cells are percentages of the charges it names); "incl." records the code
 * as included on the line, as does an included column listing names ("BAF, THC origem"); a blank charge
 * cell is no charge; an "on request" charge makes its lines on request; a "subject to" cell blocks. A row
 * with no offered freight is SKIPPED, a row with any failing cell REJECTED with that cell — never
 * half-imported.
 */

interface Slot {
  col: number;
  equipment?: IsoType;
  freight: ChargeWire;
  cell: string;
  charges: ChargeDraft[];
  included: string[];
}

type RowFail = { ok: false; code: IssueCode; message: string; ref: string };

const chargeOf = (t: ChargeTemplate, rate: string, currency: Currency, extra: Partial<ChargeWire> = {}): ChargeWire => ({
  id: t.code, code: t.code, description: t.description ?? t.code, category: t.category, basis: t.basis, rate, currency, ...extra,
});

/** "1 cbm" as a minimum in W/M (research G04: only when the mapping declares min_unit: wm). */
const WM_QUANTITY = /^(\d+(?:[.,]\d+)?)\s*(?:cbm|m3|m³|w\/m|wm)$/i;

export interface RowsResult {
  drafts: LineDraft[];
  outcomes: RowOutcome[];
  expired: { row: number; ref: string }[];
}

type Levels = { column?: Currency; header?: Currency; default?: Currency };
type HeaderCol = { header: string; col: number | null };

/** The columns a row table reads, claimed by header or letter before any row is read. */
interface Columns {
  unpivot: { col: number | null; iso: IsoType }[];
  /** The freight column, or the air table's normal rate (N). */
  freight: number | null;
  min: number | null;
  breaks: HeaderCol[];
  bands: HeaderCol[];
  charges: { spec: TableSpec["charges"][number]; col: number | null }[];
  included: number | null;
}

/** What the headers themselves say, read once: the air break minimums and the road band bounds. */
interface Headers {
  breakMins: (string | null)[];
  bandBounds: { from: string; to: string | null }[];
}

/** What every row of the table shares. */
interface Table {
  cols: Columns;
  heads: Headers;
  places: PlaceContext;
  defaultCurrency: Currency | undefined;
}

/** A row's carrier, line-end pairs, validity and currency column. */
interface Head {
  carrier: string;
  ends: [RateLineEnd, RateLineEnd][];
  validity: Validity;
  currency: Currency | undefined;
}

/** One data row being read: what the steps below share. */
interface RowScope {
  ctx: Ctx;
  frame: Frame;
  table: Table;
  levels: Levels;
  read: (col: number) => Val<ReadCell>;
}

export function interpretRows(ctx: Ctx, frame: Frame, places: PlaceContext): RowsResult {
  const cols = claimColumns(frame);
  const defaultCurrency = defaultCurrencyOf(ctx, frame);
  const table: Table = { cols, heads: readHeaders(ctx, frame, cols), places, defaultCurrency };
  const out: RowsResult = { drafts: [], outcomes: [], expired: [] };
  const readRows: number[] = [];
  for (const row of frame.dataRows) {
    const skip = skipReason(ctx, frame, row);
    if (skip) {
      out.outcomes.push({ ...at(frame, row), status: "SKIPPED", reason: skip });
      continue;
    }
    readRows.push(row);
    out.outcomes.push(interpretRow(ctx, frame, row, table, out));
  }
  checkColumns(ctx, frame, readRows);
  return out;
}

const at = (frame: Frame, row: number) => ({ sheet: frame.sheet.name, table: frame.index, row });

/**
 * One data row → its outcome, in this order: the row's head (carrier, ends, validity, currency), its
 * freight slots, the included column, the charge columns, transit; then its lines (added to `out.drafts`).
 * SKIPPED when it offers nothing (or expired, recorded in `out.expired`); REJECTED with the first failing cell.
 */
function interpretRow(ctx: Ctx, frame: Frame, row: number, table: Table, out: RowsResult): RowOutcome {
  const reject = (f: RowFail): RowOutcome => {
    ctx.addOnce(f.code, f.message, f.ref);
    return { ...at(frame, row), status: "REJECTED", code: f.code, cell: f.ref };
  };
  const skipped = (reason: string): RowOutcome => ({ ...at(frame, row), status: "SKIPPED", reason });
  if (frame.fatal) return reject({ ok: false, ...frame.fatal });

  const head = rowHead(ctx, frame, row, table.places);
  if ("expired" in head) {
    out.expired.push({ row, ref: head.expired });
    return skipped("expired");
  }
  if (!head.ok) return reject(head);
  const read = (col: number): Val<ReadCell> => {
    const r = ctx.read(frame.sheet, row, col);
    return r.ok ? { ok: true, value: r.cell } : { ok: false, code: r.code, message: r.message, ref: r.ref };
  };
  const s: RowScope = { ctx, frame, table, levels: { column: head.value.currency, default: table.defaultCurrency }, read };

  const freight = freightSlots(s);
  if (!freight.ok) return reject(freight);
  const { slots, states } = freight.value;
  if (slots.length === 0) return skipped(states.has("ON_REQUEST") ? "on_request" : "not_offered");
  if (table.cols.included !== null) {
    const inc = includedOf(frame.spec.included!, read(table.cols.included));
    if (!inc.ok) return reject(inc);
    for (const slot of slots) slot.included.push(...inc.value);
  }
  const onRequest = applyCharges(s, slots);
  if (!onRequest.ok) return reject(onRequest);
  const offered = slots.filter((slot) => !onRequest.value.has(slot));
  if (offered.length === 0) return skipped("on_request");
  const transit = transitOf(ctx, frame, row);
  if (!transit.ok) return reject(transit);
  return { ...at(frame, row), status: "MAPPED", lines: emitLines(frame, row, head.value, offered, transit.value, out.drafts) };
}

/** Claim every column the freight shape and the charge columns name, before any row is read. */
function claimColumns(frame: Frame): Columns {
  const spec = frame.spec;
  const byHeader = (h: string, what: string) => frame.locate({ header: [h] }, what);
  const unpivot = Object.entries(spec.unpivot?.columns ?? {})
    .map(([h, iso]) => ({ col: byHeader(h, `unpivot '${h}'`), iso: iso as IsoType }));
  const freight = spec.freight ? frame.locate(spec.freight, "freight") : null;
  const min = spec.freight?.min ? frame.locate(spec.freight.min, "freight min")
    : spec.breaks?.min ? frame.locate(spec.breaks.min, "minimum")
    : spec.band_columns?.min ? frame.locate(spec.band_columns.min, "band minimum") : null;
  const normal = spec.breaks ? frame.locate(spec.breaks.normal, "normal rate") : null;
  const breaks = (spec.breaks?.columns ?? []).map((h) => ({ header: h, col: byHeader(h, `break '${h}'`) }));
  const bands = (spec.band_columns?.columns ?? []).map((h) => ({ header: h, col: byHeader(h, `band '${h}'`) }));
  const charges = spec.charges.map((c) => ({ spec: c, col: frame.locate(c, `charge ${c.code}`) }));
  const included = spec.included ? frame.locate(spec.included, "included") : null;
  return { unpivot, freight: spec.freight ? freight : normal, min, breaks, bands, charges, included };
}

/** The headers' own values — air break minimums ("+ 45 kg"), road band bounds ("1–100") — and the charge columns'
 *  declared currencies; a header that does not read makes the table fatal. */
function readHeaders(ctx: Ctx, frame: Frame, cols: Columns): Headers {
  const breakMins = frame.spec.breaks && !frame.fatal ? breakMinimums(ctx, frame, cols.breaks) : [];
  // Road bands across the header ("1–100", "101–200" …) are ranges as written; the loader names a gap or overlap.
  const bandBounds = frame.spec.band_columns && !frame.fatal ? bandBoundsOf(ctx, frame, cols.bands) : [];
  for (const c of cols.charges) {
    if (c.spec.currency && !isCurrency(c.spec.currency)) {
      const message = `charge ${c.spec.code}: '${c.spec.currency}' is not a supported currency`;
      frame.fatal ??= { code: "INGEST_MAPPING_INVALID", message, ref: frame.headerRef(c.col ?? 1) };
    }
  }
  return { breakMins, bandBounds };
}

/** Air break minimums come from their headers; headers that share an endpoint are named once. */
function breakMinimums(ctx: Ctx, frame: Frame, cols: readonly HeaderCol[]): (string | null)[] {
  const ranges = cols.map((b) => parseRange(b.header, ctx.mapping.numbers));
  const mins = ranges.map((r, i) => {
    if (!r.ok || r.value.from === null) {
      const code = r.ok ? "INGEST_UNPARSEABLE_CELL" : r.code;
      const message = r.ok ? `break header '${cols[i]!.header}' does not give a minimum weight` : `break header: ${r.message}`;
      frame.fatal ??= { code, message, ref: frame.headerRef(cols[i]!.col!) };
    }
    return r.ok ? r.value.from : null;
  });
  for (const [i, j] of sharedEndpoints(ranges.flatMap((r) => (r.ok ? [r.value] : [])))) {
    const message = `break headers '${cols[i]!.header}' and '${cols[j]!.header}' share an endpoint`;
    ctx.addOnce("INGEST_RANGE_SHARED_ENDPOINT", message, frame.headerRef(cols[j]!.col!));
  }
  return mins;
}

/** The row's carrier, line ends, validity and currency column, in that order; `expired` (its end cell) when the
 *  row ended before the as-of date — its currency column is then never read. */
function rowHead(ctx: Ctx, frame: Frame, row: number, places: PlaceContext): Val<Head> | { expired: string } {
  const carrier = carrierOf(ctx, frame, row);
  if (!carrier.ok) return carrier;
  const origins = endsOf(ctx, frame, "origin", row, places);
  if (!origins.ok) return origins;
  const destinations = endsOf(ctx, frame, "destination", row, places);
  if (!destinations.ok) return destinations;
  const validity = validityOf(ctx, frame, row);
  if (!validity.ok) return validity;
  if (validity.value.to !== null && validity.value.to < ctx.options.asOf) return { expired: validity.value.cells.to };
  const currency = rowCurrencyOf(ctx, frame, row);
  if (!currency.ok) return currency;
  const ends = origins.value.ends.flatMap((o) => destinations.value.ends.map((d): [RateLineEnd, RateLineEnd] => [o, d]));
  return { ok: true, value: { carrier: carrier.value, ends, validity: validity.value, currency: currency.value } };
}

const slot = (col: number, freight: ChargeWire, cell: string, equipment?: IsoType): Slot =>
  ({ col, ...(equipment ? { equipment } : {}), freight, cell, charges: [], included: [] });

/** The freight this row offers — one slot per future line before the end pairs — and the states its cells were in. */
function freightSlots(s: RowScope): Val<{ slots: Slot[]; states: Set<ValueState> }> {
  const spec = s.frame.spec;
  const states = new Set<ValueState>();
  const slots: Slot[] = [];
  if (spec.unpivot) {
    for (const u of s.table.cols.unpivot) {
      const f = freightCell(s, u.col!);
      if (!f.ok) return f;
      states.add(f.value.state);
      if (f.value.state !== "NUMBER") continue;
      const a = amountOf(s.ctx, f.value.cell, s.levels);
      if (!a.ok) return a;
      slots.push(slot(u.col!, chargeOf(spec.unpivot.charge, a.value.amount, a.value.currency), f.value.cell.ref, u.iso));
    }
  } else if (spec.freight || spec.breaks || spec.band_columns) {
    const one = spec.band_columns ? bandSlot(s, states) : singleSlot(s, states);
    if (!one.ok) return one;
    if (one.value) slots.push(one.value);
  }
  return { ok: true, value: { slots, states } };
}

/** A freight cell's state: a number to read, not offered or on request; "subject to" or "included" fails. */
function freightCell(s: RowScope, col: number): Val<{ state: ValueState; cell: ReadCell }> {
  const r = s.read(col);
  if (!r.ok) return r;
  const { state } = valueState(r.value.text, s.ctx.mapping.tokens, "not_offered");
  const [shown, ref] = [r.value.text.trim(), r.value.ref];
  if (state === "SUBJECT_TO") {
    return { ok: false, code: "INGEST_SUBJECT_TO_UNRESOLVED", message: `freight '${shown}' is subject to a charge with no amount`, ref };
  }
  if (state === "INCLUDED") return { ok: false, code: "INGEST_UNPARSEABLE_CELL", message: `freight cannot be '${shown}' (included)`, ref };
  return { ok: true, value: { state, cell: r.value } };
}

/** The freight (or air normal-rate) column's one slot, with its minimum, its breaks and the row's equipment; null
 *  when the freight is not offered (its minimum, breaks and equipment are then never read). */
function singleSlot(s: RowScope, states: Set<ValueState>): Val<Slot | null> {
  const spec = s.frame.spec;
  const col = s.table.cols.freight!;
  const f = freightCell(s, col);
  if (!f.ok) return f;
  states.add(f.value.state);
  if (f.value.state !== "NUMBER") return { ok: true, value: null };
  const a = amountOf(s.ctx, f.value.cell, s.levels);
  if (!a.ok) return a;
  const extra: Partial<ChargeWire> = {};
  if (s.table.cols.min !== null) {
    const m = minimum(s.ctx, s.read(s.table.cols.min), a.value.amount, a.value.currency, s.levels, spec.freight?.min_unit ?? "money");
    if (!m.ok) return m;
    if (m.value !== null) extra.min = m.value;
  }
  if (spec.breaks) {
    const breaks = breaksOf(s, a.value.currency);
    if (!breaks.ok) return breaks;
    if (breaks.value.length > 0) extra.breaks = breaks.value;
  }
  const equipment = spec.columns.equipment ? equipmentOf(s) : { ok: true as const, value: undefined };
  if (!equipment.ok) return equipment;
  const template = (spec.freight ?? spec.breaks)!.charge;
  return { ok: true, value: slot(col, chargeOf(template, a.value.amount, a.value.currency, extra), f.value.cell.ref, equipment.value) };
}

/** A priced row's air Q-break rates, in the freight's currency. A blank break is that break not offered on this
 *  line — said (INGEST_BREAK_BLANK), never dropped silently. */
function breaksOf(s: RowScope, currency: Currency): Val<{ min_kg: string; rate: string }[]> {
  const breaks: { min_kg: string; rate: string }[] = [];
  for (const [i, b] of s.table.cols.breaks.entries()) {
    const r = s.read(b.col!);
    if (!r.ok) return r;
    const v = valueState(r.value.text, s.ctx.mapping.tokens, "not_offered");
    const ref = r.value.ref;
    if (v.state === "NOT_OFFERED") {
      if (r.value.text.trim() === "") {
        s.ctx.addOnce("INGEST_BREAK_BLANK", `break '${b.header}' is blank: read as not offered on this line`, ref);
      }
      continue;
    }
    if (v.state !== "NUMBER") {
      return { ok: false, code: "INGEST_UNPARSEABLE_CELL", message: `break rate '${r.value.text.trim()}' is not an amount`, ref };
    }
    const br = amountOf(s.ctx, r.value, s.levels);
    if (!br.ok) return br;
    if (br.value.currency !== currency) {
      return { ok: false, code: "INGEST_CURRENCY_CONFLICT", message: `break in ${br.value.currency}, freight in ${currency}`, ref };
    }
    breaks.push({ min_kg: s.table.heads.breakMins[i]!, rate: br.value.amount });
  }
  return { ok: true, value: breaks };
}

/** The row's equipment column, read through the mapping's spellings and the ISO 6346 table. */
function equipmentOf(s: RowScope): Val<IsoType | undefined> {
  const r = s.read(s.frame.roleCol("equipment")!);
  if (!r.ok) return r;
  const e = parseEquipment(r.value.text, s.ctx.mapping.equipment?.aliases);
  return e.ok ? { ok: true, value: e.value } : { ok: false, code: e.code, message: e.message, ref: r.value.ref };
}

/** The road band columns' one slot (G08), with its minimum; null when no band is offered. */
function bandSlot(s: RowScope, states: Set<ValueState>): Val<Slot | null> {
  const { cols, heads } = s.table;
  const banded = bandedFreight(s.ctx, s.frame.spec.band_columns!, cols.bands, heads.bandBounds, s.read, s.levels, states);
  if (!banded.ok) return banded;
  if (!banded.value) return { ok: true, value: null };
  let freight = banded.value.freight;
  if (cols.min !== null) {
    const m = minimum(s.ctx, s.read(cols.min), "0", freight.currency as Currency, s.levels, "money");
    if (!m.ok) return m;
    if (m.value !== null) freight = { ...freight, min: m.value };
  }
  return { ok: true, value: slot(cols.bands[0]!.col!, freight, banded.value.cell) };
}

/** The charge columns onto the slots they apply to (by equipment), in column order; the slots an "on request"
 *  charge makes on request. A blank cell is no charge, or 0 where the column declares `blank: zero`. */
function applyCharges(s: RowScope, slots: readonly Slot[]): Val<Set<Slot>> {
  const onRequest = new Set<Slot>();
  for (const c of s.table.cols.charges) {
    const r = s.read(c.col!);
    if (!r.ok) return r;
    const applies = slots.filter((x) => !c.spec.equipment || (x.equipment !== undefined && c.spec.equipment.includes(x.equipment)));
    if (applies.length === 0) continue;
    const v = valueState(r.value.text, s.ctx.mapping.tokens, c.spec.blank);
    const ref = r.value.ref;
    if (v.state === "SUBJECT_TO") {
      const message = `${c.spec.code} '${r.value.text.trim()}' is subject to a charge with no amount`;
      return { ok: false, code: "INGEST_SUBJECT_TO_UNRESOLVED", message, ref };
    }
    if (v.state === "NOT_OFFERED") continue;
    if (v.state === "ON_REQUEST") {
      for (const x of applies) onRequest.add(x);
      continue;
    }
    if (v.state === "INCLUDED") {
      for (const x of applies) x.included.push(c.spec.code);
      continue;
    }
    // v.text, not the cell's: a blank cell of a `blank: zero` column reads "0".
    const text = v.state === "NUMBER" ? v.text : r.value.text;
    if (c.spec.basis === "PCT_OF") {
      const p = parsePercent(text, s.ctx.mapping.numbers, r.value.type);
      if (!p.ok) return { ok: false, code: p.code, message: p.message, ref };
      const percentOf = { percent_of: [...c.spec.percent_of!] };
      for (const x of applies) x.charges.push({ wire: chargeOf(c.spec, p.value, x.freight.currency as Currency, percentOf), cell: ref });
      continue;
    }
    const a = amountOf(s.ctx, { ...r.value, text }, { ...s.levels, header: c.spec.currency as Currency | undefined });
    if (!a.ok) return a;
    for (const x of applies) x.charges.push({ wire: chargeOf(c.spec, a.value.amount, a.value.currency), cell: ref });
  }
  return { ok: true, value: onRequest };
}

/** One line draft per offered slot and end pair; their ids are positional (`<tariff>:t<table>r<row>c<col>[s<pair>]`). */
function emitLines(
  frame: Frame, row: number, head: Head, offered: readonly Slot[], transit: number | undefined, drafts: LineDraft[],
): string[] {
  const { tariff, sheet } = frame;
  const ids: string[] = [];
  for (const s of offered) {
    head.ends.forEach(([origin, destination], k) => {
      const id = `${tariff.id!}:t${frame.index + 1}r${row}c${s.col}${head.ends.length > 1 ? `s${k + 1}` : ""}`;
      ids.push(id);
      drafts.push({
        tariffId: tariff.id!, table: frame.index, sheet: sheet.name, row, id, mode: tariff.mode!, carrier: head.carrier,
        priceKind: tariff.price_kind!, priority: tariff.priority ?? 0, origin, destination,
        ...(s.equipment ? { equipment: s.equipment } : {}),
        validFrom: head.validity.from, validTo: head.validity.to, validityCells: head.validity.cells,
        constants: { ...lineConstants(frame), ...(transit !== undefined ? { transit_days: transit } : {}) },
        charges: [{ wire: s.freight, cell: s.cell }, ...s.charges],
        included: [...new Set(s.included)], cell: s.cell,
      });
    });
  }
  return ids;
}

/** A minimum: an amount ("USD 65"), or — only when declared — a W/M quantity ("1 cbm" = rate × 1). */
function minimum(ctx: Ctx, r: Val<ReadCell>, rate: string, currency: Currency, levels: Levels, unit: "money" | "wm"): Val<string | null> {
  if (!r.ok) return r;
  if (r.value.text.trim() === "") return { ok: true, value: null };
  const q = WM_QUANTITY.exec(r.value.text.trim());
  if (q && unit === "wm") {
    const n = parseDecimal(q[1]!, ctx.mapping.numbers);
    if (!n.ok) return { ok: false, code: n.code, message: n.message, ref: r.value.ref };
    return { ok: true, value: Dec.parse(rate).mul(Dec.parse(n.value)).toString() };
  }
  const a = amountOf(ctx, r.value, levels);
  if (!a.ok) return a;
  if (a.value.currency !== currency) {
    const message = `minimum in ${a.value.currency}, rate in ${currency}`;
    return { ok: false, code: "INGEST_CURRENCY_CONFLICT", message, ref: r.value.ref };
  }
  return { ok: true, value: a.value.amount };
}

/** The band columns' bounds from their headers, as written; a shared endpoint is named, a bad header is fatal. */
function bandBoundsOf(ctx: Ctx, frame: Frame, cols: readonly HeaderCol[]): { from: string; to: string | null }[] {
  const spec = frame.spec.band_columns!;
  const ranges = cols.map((b) => parseRange(b.header, ctx.mapping.numbers));
  const bounds: { from: string; to: string | null }[] = [];
  ranges.forEach((r, i) => {
    if (!r.ok || r.value.from === null) {
      const code = r.ok ? "INGEST_UNPARSEABLE_CELL" : r.code;
      const message = r.ok ? `band header '${cols[i]!.header}' does not give a lower weight` : `band header: ${r.message}`;
      frame.fatal ??= { code, message, ref: frame.headerRef(cols[i]!.col!) };
    }
    bounds.push(r.ok && r.value.from !== null ? { from: r.value.from, to: r.value.to } : { from: "0", to: null });
  });
  for (const [i, j] of sharedEndpoints(ranges.flatMap((r) => (r.ok ? [r.value] : [])))) {
    const message = `band headers '${cols[i]!.header}' and '${cols[j]!.header}' share an endpoint`;
    ctx.addOnce("INGEST_RANGE_SHARED_ENDPOINT", message, frame.headerRef(cols[j]!.col!));
  }
  const first = bounds[0];
  if (spec.from_zero && first && !frame.fatal) {
    const from = Dec.parse(first.from);
    if (from.cmp(Dec.ONE) === 0) bounds[0] = { ...first, from: "0" };
    else if (!from.isZero()) {
      const message = `from_zero: the first band '${cols[0]!.header}' starts at ${first.from} kg, not 1 kg`;
      frame.fatal = { code: "INGEST_MAPPING_MISMATCH", message, ref: frame.headerRef(cols[0]!.col!) };
    }
  }
  return bounds;
}

/** One row's band cells → its WEIGHT_BAND freight (null when no band is offered), in one currency. */
function bandedFreight(
  ctx: Ctx, spec: NonNullable<Frame["spec"]["band_columns"]>, cols: readonly { col: number | null }[],
  bounds: readonly { from: string; to: string | null }[],
  read: (col: number) => Val<ReadCell>, levels: Levels, states: Set<ValueState>,
): Val<{ freight: ChargeWire; cell: string } | null> {
  const bands: NonNullable<ChargeWire["bands"]> = [];
  let currency: Currency | null = null;
  let cell: string | null = null;
  for (const [i, b] of cols.entries()) {
    const r = read(b.col!);
    if (!r.ok) return r;
    const v = valueState(r.value.text, ctx.mapping.tokens, "not_offered");
    states.add(v.state);
    if (v.state === "NOT_OFFERED" || v.state === "ON_REQUEST") continue;
    if (v.state !== "NUMBER") {
      const code = v.state === "SUBJECT_TO" ? "INGEST_SUBJECT_TO_UNRESOLVED" : "INGEST_UNPARSEABLE_CELL";
      return { ok: false, code, message: `band rate '${r.value.text.trim()}' is not an amount`, ref: r.value.ref };
    }
    const a = amountOf(ctx, r.value, levels);
    if (!a.ok) return a;
    if (currency && a.value.currency !== currency) {
      const message = `band in ${a.value.currency}, the row's other bands in ${currency}`;
      return { ok: false, code: "INGEST_CURRENCY_CONFLICT", message, ref: r.value.ref };
    }
    currency = a.value.currency;
    cell ??= r.value.ref;
    const { from, to } = bounds[i]!;
    bands.push({ from_kg: from, ...(to === null ? {} : { to_kg: to }), basis: spec.basis, rate: a.value.amount });
  }
  if (bands.length === 0) return { ok: true, value: null };
  const t = spec.charge;
  const freight = {
    id: t.code, code: t.code, description: t.description ?? t.code, category: t.category, basis: t.basis, currency: currency!, bands,
  };
  return { ok: true, value: { cell: cell!, freight } };
}

export function transitOf(ctx: Ctx, frame: Frame, row: number): Val<number | undefined> {
  if (!frame.spec.columns.transit_days) return { ok: true, value: undefined };
  const r = ctx.read(frame.sheet, row, frame.roleCol("transit_days")!);
  if (!r.ok) return { ok: false, code: r.code, message: r.message, ref: r.ref };
  const t = r.cell.text.trim();
  if (t === "") return { ok: true, value: undefined };
  if (/^\d{1,3}$/.test(t) && Number(t) <= 365) return { ok: true, value: Number(t) };
  return { ok: false, code: "INGEST_UNPARSEABLE_CELL", message: `transit '${t}' is not whole days`, ref: r.cell.ref };
}

/** The tariff's person-confirmed line constants, without their source list. */
export function lineConstants(frame: Frame): LineDraft["constants"] {
  const { sources: _sources, ...rest } = frame.tariff.line ?? {};
  return rest;
}

/** Charge ids are unique per line: a second charge with the same code gets "-2", "-3" …. */
export function uniqueIds(charges: readonly ChargeDraft[], taken: Set<string> = new Set()): ChargeDraft[] {
  return charges.map((c) => {
    let id = c.wire.id;
    for (let n = 2; taken.has(id); n++) id = `${c.wire.id}-${n}`;
    taken.add(id);
    return { ...c, wire: { ...c.wire, id } };
  });
}
