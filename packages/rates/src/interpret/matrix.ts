import { Dec } from "../../../core/src/money/dec.js";
import type { Currency } from "../../../core/src/money/money.js";
import type { RateLineEnd } from "../../../core/src/tariff/model.js";
import type { IssueCode } from "../codes.js";
import { resolvePlace, type PlaceContext } from "../parse/place.js";
import { parseRange } from "../parse/range.js";
import { valueState } from "../parse/token.js";
import type { Ctx } from "./context.js";
import type { LineDraft, RowOutcome } from "./draft.js";
import { lineConstants, type RowsResult } from "./rows.js";
import { checkColumns, skipReason, type Frame } from "./table.js";
import { amountOf, carrierOf, defaultCurrencyOf, endsOf, validityOf } from "./values.js";

/**
 * The road band matrix (research G07, WGR): a weight column down the rows ("bis kg" 30, 50, 75 …) and
 * one zone per column; each zone column is one LTL line whose single WEIGHT_BAND freight charge takes a
 * band from every row. Upper bounds only become contiguous whole-kg bands from 0 kg (research D2); a
 * blank cell leaves that line without the band, which the loader names as a gap. Carrier, the other
 * line end and the validity are the table's (a constant or a cell), never per row.
 */

interface Band {
  from: string;
  to: string | null;
  rate: string;
}

export function interpretMatrix(ctx: Ctx, frame: Frame, places: PlaceContext): RowsResult {
  const { spec, sheet, tariff } = frame;
  const bands = spec.bands!;
  const base = { sheet: sheet.name, table: frame.index };
  const outcomes: RowOutcome[] = [];
  const weightCol = frame.locate(bands.weight, "weight");
  const columns = Object.entries(bands.lines).map(([header, end]) => ({ header, end, col: frame.locate({ header: [header] }, `zone '${header}'`) }));
  const defaultCurrency = defaultCurrencyOf(ctx, frame);

  type Fail = { code: IssueCode; message: string; ref: string };
  let tableFail: Fail | null = frame.fatal;
  const carrier = tableFail ? null : carrierOf(ctx, frame, null);
  if (carrier && !carrier.ok) tableFail = carrier;
  const otherEnd = bands.end === "destination" ? "origin" : "destination";
  const other = tableFail ? null : endsOf(ctx, frame, otherEnd, null, places);
  if (other && !other.ok) tableFail = other;
  const validity = tableFail ? null : validityOf(ctx, frame, null);
  if (validity && !validity.ok) tableFail = validity;
  const ends: (RateLineEnd | null)[] = columns.map((c) => {
    if (tableFail) return null;
    const r = resolvePlace(c.end, places);
    if (!r.ok) tableFail = { code: r.code, message: `zone column '${c.header}': ${r.message}`, ref: frame.headerRef(c.col ?? 1) };
    return r.ok ? r.value : null;
  });
  if (tableFail) ctx.addOnce(tableFail.code, tableFail.message, tableFail.ref);
  const expiredTable = !tableFail && validity!.ok && validity!.value.to !== null && validity!.value.to < ctx.options.asOf;

  const perLine: { bands: Band[]; currency: Currency | null }[] = columns.map(() => ({ bands: [], currency: null }));
  let prevUpper: Dec | null = null;
  const readRows: number[] = [];
  const expired: { row: number; ref: string }[] = [];
  for (const row of frame.dataRows) {
    const skip = skipReason(ctx, frame, row);
    if (skip) {
      outcomes.push({ ...base, row, status: "SKIPPED", reason: skip });
      continue;
    }
    readRows.push(row);
    const reject = (f: Fail): void => {
      ctx.addOnce(f.code, f.message, f.ref);
      outcomes.push({ ...base, row, status: "REJECTED", code: f.code, cell: f.ref });
    };
    if (tableFail) {
      outcomes.push({ ...base, row, status: "REJECTED", code: tableFail.code, cell: tableFail.ref });
      continue;
    }
    if (expiredTable) {
      expired.push({ row, ref: validity!.ok ? validity!.value.cells.to : "" });
      outcomes.push({ ...base, row, status: "SKIPPED", reason: "expired" });
      continue;
    }
    const w = ctx.read(sheet, row, weightCol!);
    if (!w.ok) { reject(w); continue; }
    const range = parseRange(w.cell.text, ctx.mapping.numbers, bands.ranges === "upper_only" ? "upto" : undefined);
    if (!range.ok) { reject({ ...range, ref: w.cell.ref }); continue; }
    let band: { from: string; to: string | null };
    if (bands.ranges === "upper_only") {
      const to = range.value.to === null || range.value.from !== null ? null : Dec.parse(range.value.to);
      if (!to || to.round(0, "FLOOR").cmp(to) !== 0) { reject({ code: "INGEST_UNPARSEABLE_CELL", message: `'${w.cell.text.trim()}' is not a whole-kg upper bound`, ref: w.cell.ref }); continue; }
      if (prevUpper && to.cmp(prevUpper) <= 0) { reject({ code: "INGEST_UNPARSEABLE_CELL", message: `band bound ${to} does not increase on ${prevUpper}`, ref: w.cell.ref }); continue; }
      band = { from: prevUpper ? prevUpper.add(Dec.ONE).toString() : "0", to: to.toString() };
      prevUpper = to;
    } else {
      if (range.value.from === null) { reject({ code: "INGEST_UNPARSEABLE_CELL", message: `'${w.cell.text.trim()}' has no lower bound`, ref: w.cell.ref }); continue; }
      band = { from: range.value.from, to: range.value.to };
    }

    const got: { i: number; rate: string; currency: Currency }[] = [];
    let failed: Fail | null = null;
    for (const [i, c] of columns.entries()) {
      const r = ctx.read(sheet, row, c.col!);
      if (!r.ok) { failed = r; break; }
      const v = valueState(r.cell.text, ctx.mapping.tokens, "not_offered");
      if (v.state === "NOT_OFFERED") continue;
      if (v.state !== "NUMBER") { failed = { code: v.state === "SUBJECT_TO" ? "INGEST_SUBJECT_TO_UNRESOLVED" : "INGEST_UNPARSEABLE_CELL", message: `band rate '${r.cell.text.trim()}' is not an amount`, ref: r.cell.ref }; break; }
      const a = amountOf(ctx, r.cell, { default: defaultCurrency });
      if (!a.ok) { failed = a; break; }
      const line = perLine[i]!;
      if (line.currency && line.currency !== a.value.currency) { failed = { code: "INGEST_CURRENCY_CONFLICT", message: `band in ${a.value.currency}, the zone's other bands in ${line.currency}`, ref: r.cell.ref }; break; }
      got.push({ i, rate: a.value.amount, currency: a.value.currency });
    }
    if (failed) { reject(failed); continue; }
    if (got.length === 0) {
      outcomes.push({ ...base, row, status: "SKIPPED", reason: "not_offered" });
      continue;
    }
    for (const g of got) {
      perLine[g.i]!.bands.push({ ...band, rate: g.rate });
      perLine[g.i]!.currency = g.currency;
    }
    outcomes.push({ ...base, row, status: "MAPPED", lines: got.map((g) => lineId(frame, columns[g.i]!.col!)) });
  }
  checkColumns(ctx, frame, readRows);

  const drafts: LineDraft[] = [];
  if (!tableFail && !expiredTable) {
    for (const [i, c] of columns.entries()) {
      const line = perLine[i]!;
      if (line.bands.length === 0) continue;
      const zoneEnd = ends[i]!;
      const fixed = other!.ok ? other!.value.ends[0]! : zoneEnd;
      const v = validity!.ok ? validity!.value : null;
      drafts.push({
        tariffId: tariff.id!, table: frame.index, sheet: sheet.name, row: null, id: lineId(frame, c.col!), mode: tariff.mode!,
        carrier: carrier!.ok ? carrier!.value : "", priceKind: tariff.price_kind!, priority: tariff.priority ?? 0,
        origin: bands.end === "destination" ? fixed : zoneEnd, destination: bands.end === "destination" ? zoneEnd : fixed,
        validFrom: v!.from, validTo: v!.to, validityCells: v!.cells, constants: lineConstants(frame),
        charges: [{
          cell: frame.headerRef(c.col!),
          wire: {
            id: bands.charge.code, code: bands.charge.code, description: bands.charge.description ?? bands.charge.code,
            category: bands.charge.category, basis: bands.charge.basis, currency: line.currency!,
            bands: line.bands.map((b) => ({ from_kg: b.from, ...(b.to === null ? {} : { to_kg: b.to }), basis: bands.basis, rate: b.rate })),
          },
        }],
        included: [], cell: frame.headerRef(c.col!),
      });
    }
  }
  return { drafts, outcomes, expired };
}

const lineId = (frame: Frame, col: number): string => `${frame.tariff.id!}:t${frame.index + 1}c${col}`;
