import { Dec } from "../../../core/src/money/dec.js";
import { isCurrency, type Currency } from "../../../core/src/money/money.js";
import type { IsoType } from "../../../core/src/places/equipment.js";
import type { ChargeWire, RateLineEnd } from "../../../core/src/tariff/model.js";
import type { IssueCode } from "../codes.js";
import type { ChargeTemplate } from "../mapping.js";
import { parseEquipment } from "../parse/equipment.js";
import { parseDecimal, parsePercent } from "../parse/number.js";
import type { PlaceContext } from "../parse/place.js";
import { parseRange, sharedEndpoints } from "../parse/range.js";
import { valueState, type ValueState } from "../parse/token.js";
import type { Ctx, ReadCell } from "./context.js";
import type { ChargeDraft, LineDraft, RowOutcome } from "./draft.js";
import { checkColumns, skipReason, type Frame } from "./table.js";
import { amountOf, carrierOf, defaultCurrencyOf, endsOf, includedOf, rowCurrencyOf, validityOf, type Val } from "./values.js";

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

export function interpretRows(ctx: Ctx, frame: Frame, places: PlaceContext): RowsResult {
  const { spec, sheet, tariff } = frame;
  const drafts: LineDraft[] = [];
  const outcomes: RowOutcome[] = [];
  const expired: { row: number; ref: string }[] = [];
  const tokens = ctx.mapping.tokens;
  const tariffId = tariff.id!;
  const base = { sheet: sheet.name, table: frame.index };

  // Claim every column the freight shape and the charge columns name, before any row is read.
  const unpivot = spec.unpivot ? Object.entries(spec.unpivot.columns).map(([h, iso]) => ({ col: frame.locate({ header: [h] }, `unpivot '${h}'`), iso: iso as IsoType })) : [];
  const freightCol = spec.freight ? frame.locate(spec.freight, "freight") : null;
  const minCol = spec.freight?.min ? frame.locate(spec.freight.min, "freight min")
    : spec.breaks?.min ? frame.locate(spec.breaks.min, "minimum")
    : spec.band_columns?.min ? frame.locate(spec.band_columns.min, "band minimum") : null;
  const normalCol = spec.breaks ? frame.locate(spec.breaks.normal, "normal rate") : null;
  const breakCols = (spec.breaks?.columns ?? []).map((h) => ({ header: h, col: frame.locate({ header: [h] }, `break '${h}'`) }));
  const bandCols = (spec.band_columns?.columns ?? []).map((h) => ({ header: h, col: frame.locate({ header: [h] }, `band '${h}'`) }));
  const chargeCols = spec.charges.map((c) => ({ spec: c, col: frame.locate(c, `charge ${c.code}`) }));
  const includedCol = spec.included ? frame.locate(spec.included, "included") : null;
  const defaultCurrency = defaultCurrencyOf(ctx, frame);

  // Air break minimums come from their headers; headers that share an endpoint are named once.
  const breakMins: (string | null)[] = [];
  if (spec.breaks && !frame.fatal) {
    const ranges = breakCols.map((b) => parseRange(b.header, ctx.mapping.numbers));
    ranges.forEach((r, i) => {
      if (!r.ok || r.value.from === null) {
        const code = r.ok ? "INGEST_UNPARSEABLE_CELL" : r.code;
        const message = r.ok ? `break header '${breakCols[i]!.header}' does not give a minimum weight` : `break header: ${r.message}`;
        frame.fatal ??= { code, message, ref: frame.headerRef(breakCols[i]!.col!) };
      }
      breakMins.push(r.ok ? r.value.from : null);
    });
    const shared = sharedEndpoints(ranges.flatMap((r) => (r.ok ? [r.value] : [])));
    for (const [i, j] of shared) {
      ctx.addOnce("INGEST_RANGE_SHARED_ENDPOINT", `break headers '${breakCols[i]!.header}' and '${breakCols[j]!.header}' share an endpoint`, frame.headerRef(breakCols[j]!.col!));
    }
  }
  // Road bands across the header ("1–100", "101–200" …) are ranges as written; the loader names a gap or overlap.
  const bandBounds = spec.band_columns && !frame.fatal ? bandBoundsOf(ctx, frame, bandCols) : [];
  for (const c of chargeCols) {
    if (c.spec.currency && !isCurrency(c.spec.currency)) {
      frame.fatal ??= { code: "INGEST_MAPPING_INVALID", message: `charge ${c.spec.code}: '${c.spec.currency}' is not a supported currency`, ref: frame.headerRef(c.col ?? 1) };
    }
  }

  const readRows: number[] = [];
  for (const row of frame.dataRows) {
    const reject = (f: RowFail): void => {
      ctx.addOnce(f.code, f.message, f.ref);
      outcomes.push({ ...base, row, status: "REJECTED", code: f.code, cell: f.ref });
    };
    const skip = skipReason(ctx, frame, row);
    if (skip) {
      outcomes.push({ ...base, row, status: "SKIPPED", reason: skip });
      continue;
    }
    readRows.push(row);
    if (frame.fatal) {
      reject({ ok: false, ...frame.fatal });
      continue;
    }
    const read = (col: number): Val<ReadCell> => {
      const r = ctx.read(sheet, row, col);
      return r.ok ? { ok: true, value: r.cell } : { ok: false, code: r.code, message: r.message, ref: r.ref };
    };

    const carrier = carrierOf(ctx, frame, row);
    if (!carrier.ok) { reject(carrier); continue; }
    const origins = endsOf(ctx, frame, "origin", row, places);
    if (!origins.ok) { reject(origins); continue; }
    const destinations = endsOf(ctx, frame, "destination", row, places);
    if (!destinations.ok) { reject(destinations); continue; }
    const validity = validityOf(ctx, frame, row);
    if (!validity.ok) { reject(validity); continue; }
    if (validity.value.to !== null && validity.value.to < ctx.options.asOf) {
      expired.push({ row, ref: validity.value.cells.to });
      outcomes.push({ ...base, row, status: "SKIPPED", reason: "expired" });
      continue;
    }
    const rowCurrency = rowCurrencyOf(ctx, frame, row);
    if (!rowCurrency.ok) { reject(rowCurrency); continue; }
    const levels = { column: rowCurrency.value, default: defaultCurrency };

    // ── Freight: the slots this row offers ──
    const slots: Slot[] = [];
    const states = new Set<ValueState>();
    let failed: RowFail | null = null;
    const freightCell = (col: number): Val<{ state: ValueState; cell: ReadCell; text?: string }> => {
      const r = read(col);
      if (!r.ok) return r;
      const v = valueState(r.value.text, tokens, "not_offered");
      if (v.state === "SUBJECT_TO") return { ok: false, code: "INGEST_SUBJECT_TO_UNRESOLVED", message: `freight '${r.value.text.trim()}' is subject to a charge with no amount`, ref: r.value.ref };
      if (v.state === "INCLUDED") return { ok: false, code: "INGEST_UNPARSEABLE_CELL", message: `freight cannot be '${r.value.text.trim()}' (included)`, ref: r.value.ref };
      return { ok: true, value: { state: v.state, cell: r.value, ...(v.state === "NUMBER" ? { text: v.text } : {}) } };
    };

    if (spec.unpivot) {
      for (const u of unpivot) {
        const f = freightCell(u.col!);
        if (!f.ok) { failed = f; break; }
        states.add(f.value.state);
        if (f.value.state !== "NUMBER") continue;
        const a = amountOf(ctx, f.value.cell, levels);
        if (!a.ok) { failed = a; break; }
        slots.push({ col: u.col!, equipment: u.iso, freight: chargeOf(spec.unpivot.charge, a.value.amount, a.value.currency), cell: f.value.cell.ref, charges: [], included: [] });
      }
    } else if (spec.freight || spec.breaks) {
      const col = (spec.freight ? freightCol : normalCol)!;
      const template = (spec.freight ?? spec.breaks)!.charge;
      const f = freightCell(col);
      if (!f.ok) failed = f;
      else {
        states.add(f.value.state);
        if (f.value.state === "NUMBER") {
          const a = amountOf(ctx, f.value.cell, levels);
          if (!a.ok) failed = a;
          else {
            const extra: Partial<ChargeWire> = {};
            if (minCol !== null) {
              const m = minimum(ctx, read(minCol), a.value.amount, a.value.currency, levels, spec.freight?.min_unit ?? "money");
              if (!m.ok) failed = m;
              else if (m.value !== null) extra.min = m.value;
            }
            if (!failed && spec.breaks) {
              const breaks: { min_kg: string; rate: string }[] = [];
              for (const [i, b] of breakCols.entries()) {
                const r = read(b.col!);
                if (!r.ok) { failed = r; break; }
                const v = valueState(r.value.text, tokens, "not_offered");
                if (v.state === "NOT_OFFERED") {
                  // A blank break is that break not offered on this line — said, never dropped silently.
                  if (r.value.text.trim() === "") ctx.addOnce("INGEST_BREAK_BLANK", `break '${b.header}' is blank: read as not offered on this line`, r.value.ref);
                  continue;
                }
                if (v.state !== "NUMBER") { failed = { ok: false, code: "INGEST_UNPARSEABLE_CELL", message: `break rate '${r.value.text.trim()}' is not an amount`, ref: r.value.ref }; break; }
                const br = amountOf(ctx, r.value, levels);
                if (!br.ok) { failed = br; break; }
                if (br.value.currency !== a.value.currency) { failed = { ok: false, code: "INGEST_CURRENCY_CONFLICT", message: `break in ${br.value.currency}, freight in ${a.value.currency}`, ref: r.value.ref }; break; }
                breaks.push({ min_kg: breakMins[i]!, rate: br.value.amount });
              }
              if (breaks.length > 0) extra.breaks = breaks;
            }
            let equipment: IsoType | undefined;
            if (!failed && spec.columns.equipment) {
              const r = read(frame.roleCol("equipment")!);
              const e = r.ok ? parseEquipment(r.value.text, ctx.mapping.equipment?.aliases) : null;
              if (!r.ok) failed = r;
              else if (!e!.ok) failed = { ok: false, code: e!.code, message: e!.message, ref: r.value.ref };
              else equipment = e!.value;
            }
            if (!failed) slots.push({ col, ...(equipment ? { equipment } : {}), freight: chargeOf(template, a.value.amount, a.value.currency, extra), cell: f.value.cell.ref, charges: [], included: [] });
          }
        }
      }
    } else if (spec.band_columns) {
      const banded = bandedFreight(ctx, spec.band_columns, bandCols, bandBounds, read, levels, states);
      if (!banded.ok) failed = banded;
      else if (banded.value) {
        let min: string | null = null;
        if (minCol !== null) {
          const m = minimum(ctx, read(minCol), "0", banded.value.freight.currency as Currency, levels, "money");
          if (!m.ok) failed = m;
          else min = m.value;
        }
        if (!failed) {
          const freight = min === null ? banded.value.freight : { ...banded.value.freight, min };
          slots.push({ col: bandCols[0]!.col!, freight, cell: banded.value.cell, charges: [], included: [] });
        }
      }
    }
    if (failed) { reject(failed); continue; }
    if (slots.length === 0) {
      outcomes.push({ ...base, row, status: "SKIPPED", reason: states.has("ON_REQUEST") ? "on_request" : "not_offered" });
      continue;
    }

    // ── What the freight includes, by name ──
    if (includedCol !== null) {
      const inc = includedOf(spec.included!, read(includedCol));
      if (!inc.ok) { reject(inc); continue; }
      for (const s of slots) s.included.push(...inc.value);
    }

    // ── Charge columns ──
    let onRequest = new Set<Slot>();
    for (const c of chargeCols) {
      const r = read(c.col!);
      if (!r.ok) { failed = r; break; }
      const applies = slots.filter((s) => !c.spec.equipment || (s.equipment !== undefined && c.spec.equipment.includes(s.equipment)));
      if (applies.length === 0) continue;
      const v = valueState(r.value.text, tokens, c.spec.blank);
      if (v.state === "SUBJECT_TO") { failed = { ok: false, code: "INGEST_SUBJECT_TO_UNRESOLVED", message: `${c.spec.code} '${r.value.text.trim()}' is subject to a charge with no amount`, ref: r.value.ref }; break; }
      if (v.state === "NOT_OFFERED") continue;
      if (v.state === "ON_REQUEST") { onRequest = new Set([...onRequest, ...applies]); continue; }
      if (v.state === "INCLUDED") { for (const s of applies) s.included.push(c.spec.code); continue; }
      if (c.spec.basis === "PCT_OF") {
        const p = parsePercent(v.state === "NUMBER" ? v.text : r.value.text, ctx.mapping.numbers, r.value.type);
        if (!p.ok) { failed = { ok: false, code: p.code, message: p.message, ref: r.value.ref }; break; }
        for (const s of applies) s.charges.push({ wire: chargeOf(c.spec, p.value, s.freight.currency as Currency, { percent_of: [...c.spec.percent_of!] }), cell: r.value.ref });
        continue;
      }
      // v.text, not the cell's: a blank cell of a `blank: zero` column reads "0".
      const text = v.state === "NUMBER" ? v.text : r.value.text;
      const a = amountOf(ctx, { ...r.value, text }, { ...levels, header: c.spec.currency as Currency | undefined });
      if (!a.ok) { failed = a; break; }
      for (const s of applies) s.charges.push({ wire: chargeOf(c.spec, a.value.amount, a.value.currency), cell: r.value.ref });
    }
    if (failed) { reject(failed); continue; }
    const offered = slots.filter((s) => !onRequest.has(s));
    if (offered.length === 0) {
      outcomes.push({ ...base, row, status: "SKIPPED", reason: "on_request" });
      continue;
    }

    const transit = transitOf(ctx, frame, row);
    if (!transit.ok) { reject(transit); continue; }
    const lineIds: string[] = [];
    const pairs: [RateLineEnd, RateLineEnd][] = origins.value.ends.flatMap((o) => destinations.value.ends.map((d) => [o, d] as [RateLineEnd, RateLineEnd]));
    for (const s of offered) {
      pairs.forEach(([origin, destination], k) => {
        const id = `${tariffId}:t${frame.index + 1}r${row}c${s.col}${pairs.length > 1 ? `s${k + 1}` : ""}`;
        lineIds.push(id);
        drafts.push({
          tariffId, table: frame.index, sheet: sheet.name, row, id, mode: tariff.mode!, carrier: carrier.value, priceKind: tariff.price_kind!,
          priority: tariff.priority ?? 0, origin, destination, ...(s.equipment ? { equipment: s.equipment } : {}),
          validFrom: validity.value.from, validTo: validity.value.to, validityCells: validity.value.cells,
          constants: { ...lineConstants(frame), ...(transit.value !== undefined ? { transit_days: transit.value } : {}) },
          charges: [{ wire: s.freight, cell: s.cell }, ...s.charges],
          included: [...new Set(s.included)], cell: s.cell,
        });
      });
    }
    outcomes.push({ ...base, row, status: "MAPPED", lines: lineIds });
  }
  checkColumns(ctx, frame, readRows);
  return { drafts, outcomes, expired };
}

/** A minimum: an amount ("USD 65"), or — only when declared — a W/M quantity ("1 cbm" = rate × 1). */
function minimum(ctx: Ctx, r: Val<ReadCell>, rate: string, currency: Currency, levels: { column?: Currency; default?: Currency }, unit: "money" | "wm"): Val<string | null> {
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
  if (a.value.currency !== currency) return { ok: false, code: "INGEST_CURRENCY_CONFLICT", message: `minimum in ${a.value.currency}, rate in ${currency}`, ref: r.value.ref };
  return { ok: true, value: a.value.amount };
}

/** The band columns' bounds from their headers, as written; a shared endpoint is named, a bad header is fatal. */
function bandBoundsOf(ctx: Ctx, frame: Frame, cols: readonly { header: string; col: number | null }[]): { from: string; to: string | null }[] {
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
    ctx.addOnce("INGEST_RANGE_SHARED_ENDPOINT", `band headers '${cols[i]!.header}' and '${cols[j]!.header}' share an endpoint`, frame.headerRef(cols[j]!.col!));
  }
  const first = bounds[0];
  if (spec.from_zero && first && !frame.fatal) {
    const from = Dec.parse(first.from);
    if (from.cmp(Dec.ONE) === 0) bounds[0] = { ...first, from: "0" };
    else if (!from.isZero()) frame.fatal = { code: "INGEST_MAPPING_MISMATCH", message: `from_zero: the first band '${cols[0]!.header}' starts at ${first.from} kg, not 1 kg`, ref: frame.headerRef(cols[0]!.col!) };
  }
  return bounds;
}

/** One row's band cells → its WEIGHT_BAND freight (null when no band is offered), in one currency. */
function bandedFreight(
  ctx: Ctx, spec: NonNullable<Frame["spec"]["band_columns"]>, cols: readonly { col: number | null }[], bounds: readonly { from: string; to: string | null }[],
  read: (col: number) => Val<ReadCell>, levels: { column?: Currency; default?: Currency }, states: Set<ValueState>,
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
      return { ok: false, code: v.state === "SUBJECT_TO" ? "INGEST_SUBJECT_TO_UNRESOLVED" : "INGEST_UNPARSEABLE_CELL", message: `band rate '${r.value.text.trim()}' is not an amount`, ref: r.value.ref };
    }
    const a = amountOf(ctx, r.value, levels);
    if (!a.ok) return a;
    if (currency && a.value.currency !== currency) return { ok: false, code: "INGEST_CURRENCY_CONFLICT", message: `band in ${a.value.currency}, the row's other bands in ${currency}`, ref: r.value.ref };
    currency = a.value.currency;
    cell ??= r.value.ref;
    const { from, to } = bounds[i]!;
    bands.push({ from_kg: from, ...(to === null ? {} : { to_kg: to }), basis: spec.basis, rate: a.value.amount });
  }
  if (bands.length === 0) return { ok: true, value: null };
  const t = spec.charge;
  return { ok: true, value: { cell: cell!, freight: { id: t.code, code: t.code, description: t.description ?? t.code, category: t.category, basis: t.basis, currency: currency!, bands } } };
}

export function transitOf(ctx: Ctx, frame: Frame, row: number): Val<number | undefined> {
  if (!frame.spec.columns.transit_days) return { ok: true, value: undefined };
  const r = ctx.read(frame.sheet, row, frame.roleCol("transit_days")!);
  if (!r.ok) return { ok: false, code: r.code, message: r.message, ref: r.ref };
  const t = r.cell.text.trim();
  if (t === "") return { ok: true, value: undefined };
  return /^\d{1,3}$/.test(t) && Number(t) <= 365 ? { ok: true, value: Number(t) } : { ok: false, code: "INGEST_UNPARSEABLE_CELL", message: `transit '${t}' is not whole days`, ref: r.cell.ref };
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
