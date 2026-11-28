import { canonicalJson, type ChargeWire, type RateLineEnd } from "../../../core/src/tariff/model.js";
import type { IsoType } from "../../../core/src/places/equipment.js";
import type { IssueCode } from "../codes.js";
import { parseEquipment } from "../parse/equipment.js";
import type { PlaceContext } from "../parse/place.js";
import { norm } from "../parse/result.js";
import { valueState } from "../parse/token.js";
import { address, cellRef } from "../read/grid.js";
import type { Ctx, ReadCell } from "./context.js";
import type { ChargeDraft, LineDraft, RowOutcome } from "./draft.js";
import { lineConstants, transitOf, type RowsResult } from "./rows.js";
import { checkColumns, skipReason, type Frame } from "./table.js";
import { amountOf, carrierOf, defaultCurrencyOf, endsOf, includedOf, rowCurrencyOf, validityOf, type Val, type Validity } from "./values.js";

/**
 * The long layout, one row per charge (research G02, the Maersk "BAS + Surcharges" tab): Receipt ·
 * Delivery · Equipment · Effective · Expiry · Charge · Currency · Amount. Rows with the same carrier, line
 * ends, equipment and validity make one line; the code column names each row's charge (only the codes
 * the mapping declares — any other rejects the row) and the amount column holds it. A line needs exactly
 * one freight row: a lane whose freight is blank is not offered and one whose freight or any charge is on
 * request is on request (every row of it SKIPPED with that reason); surcharge rows with no freight row,
 * or a second row with the same charge, are REJECTED. "incl." and an included column record codes as
 * included on the line (D3). Each row maps to its line; each charge keeps its amount cell.
 */

type RowFail = { ok: false; code: IssueCode; message: string; ref: string };

interface Group {
  rows: number[];
  carrier: string;
  origins: RateLineEnd[];
  destinations: RateLineEnd[];
  equipment?: IsoType;
  validity: Validity;
  freight: { row: number; charge: ChargeDraft; transit?: number } | null;
  freightState: "NUMBER" | "NOT_OFFERED" | null;
  onRequest: boolean;
  charges: ChargeDraft[];
  codes: Set<string>;
  included: string[];
}

export function interpretLong(ctx: Ctx, frame: Frame, places: PlaceContext): RowsResult {
  const { spec, sheet, tariff } = frame;
  const long = spec.long!;
  const base = { sheet: sheet.name, table: frame.index };
  const codeCol = frame.locate(long.code, "charge code");
  const amountCol = frame.locate(long.amount, "amount");
  const includedCol = spec.included ? frame.locate(spec.included, "included") : null;
  const defaultCurrency = defaultCurrencyOf(ctx, frame);
  const freightKey = norm(long.freight);

  const settled = new Map<number, RowOutcome>();
  const groups = new Map<string, Group>();
  const expired: { row: number; ref: string }[] = [];
  const readRows: number[] = [];

  for (const row of frame.dataRows) {
    const reject = (f: RowFail): void => {
      ctx.addOnce(f.code, f.message, f.ref);
      settled.set(row, { ...base, row, status: "REJECTED", code: f.code, cell: f.ref });
    };
    const skip = skipReason(ctx, frame, row);
    if (skip) {
      settled.set(row, { ...base, row, status: "SKIPPED", reason: skip });
      continue;
    }
    readRows.push(row);
    if (frame.fatal) { reject({ ok: false, ...frame.fatal }); continue; }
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
      settled.set(row, { ...base, row, status: "SKIPPED", reason: "expired" });
      continue;
    }
    const rowCurrency = rowCurrencyOf(ctx, frame, row);
    if (!rowCurrency.ok) { reject(rowCurrency); continue; }
    let equipment: IsoType | undefined;
    if (spec.columns.equipment) {
      const r = read(frame.roleCol("equipment")!);
      if (!r.ok) { reject(r); continue; }
      const e = parseEquipment(r.value.text, ctx.mapping.equipment?.aliases);
      if (!e.ok) { reject({ ok: false, code: e.code, message: e.message, ref: r.value.ref }); continue; }
      equipment = e.value;
    }

    // ── The row's charge: its code, then its amount ──
    const codeCell = read(codeCol!);
    if (!codeCell.ok) { reject(codeCell); continue; }
    const codeText = norm(codeCell.value.text);
    const declared = Object.entries(long.charges).find(([k]) => norm(k) === codeText);
    if (!declared) {
      reject({ ok: false, code: "INGEST_UNKNOWN_CHARGE_CODE", message: `charge '${codeCell.value.text.trim().slice(0, 60)}' is not one the mapping declares for this table`, ref: codeCell.value.ref });
      continue;
    }
    const [sheetCode, template] = declared;
    const isFreight = norm(sheetCode) === freightKey;
    const amountCell = read(amountCol!);
    if (!amountCell.ok) { reject(amountCell); continue; }
    const v = valueState(amountCell.value.text, ctx.mapping.tokens, "not_offered");
    if (v.state === "SUBJECT_TO") {
      reject({ ok: false, code: "INGEST_SUBJECT_TO_UNRESOLVED", message: `${template.code} '${amountCell.value.text.trim()}' is subject to a charge with no amount`, ref: amountCell.value.ref });
      continue;
    }
    if (v.state === "INCLUDED" && isFreight) {
      reject({ ok: false, code: "INGEST_UNPARSEABLE_CELL", message: `freight cannot be '${amountCell.value.text.trim()}' (included)`, ref: amountCell.value.ref });
      continue;
    }
    let charge: ChargeDraft | null = null;
    if (v.state === "NUMBER") {
      const a = amountOf(ctx, amountCell.value, { column: rowCurrency.value, default: defaultCurrency });
      if (!a.ok) { reject(a); continue; }
      const wire: ChargeWire = {
        id: template.code, code: template.code, description: template.description ?? template.code, category: template.category,
        basis: template.basis, rate: a.value.amount, currency: a.value.currency,
      };
      charge = { wire, cell: amountCell.value.ref };
    }
    const inc = includedCol !== null ? includedOf(spec.included!, read(includedCol)) : { ok: true as const, value: [] as string[] };
    if (!inc.ok) { reject(inc); continue; }
    const transit = isFreight ? transitOf(ctx, frame, row) : { ok: true as const, value: undefined };
    if (!transit.ok) { reject(transit); continue; }

    // ── Into its line's group ──
    const key = canonicalJson([carrier.value, origins.value.ends, destinations.value.ends, equipment ?? null, validity.value.from, validity.value.to]);
    let g = groups.get(key);
    if (!g) {
      g = {
        rows: [], carrier: carrier.value, origins: origins.value.ends, destinations: destinations.value.ends, ...(equipment ? { equipment } : {}),
        validity: validity.value, freight: null, freightState: null, onRequest: false, charges: [], codes: new Set(), included: [],
      };
      groups.set(key, g);
    }
    if (g.codes.has(norm(sheetCode))) {
      reject({ ok: false, code: "INGEST_DUPLICATE_IN_FILE", message: `row ${row} repeats charge '${codeCell.value.text.trim()}' of the same lane, equipment and validity`, ref: amountCell.value.ref });
      continue;
    }
    g.codes.add(norm(sheetCode));
    g.rows.push(row);
    for (const code of inc.value) if (!g.included.includes(code)) g.included.push(code);
    if (v.state === "ON_REQUEST") g.onRequest = true;
    if (v.state === "INCLUDED" && !g.included.includes(template.code)) g.included.push(template.code);
    if (isFreight) {
      g.freightState = v.state === "NUMBER" ? "NUMBER" : v.state === "NOT_OFFERED" ? "NOT_OFFERED" : null;
      if (charge) g.freight = { row, charge, ...(transit.value !== undefined ? { transit: transit.value } : {}) };
    } else if (charge) g.charges.push(charge);
  }

  // ── Each group: one line per end pair, or every row of it skipped or rejected together ──
  const drafts: LineDraft[] = [];
  const tariffId = tariff.id!;
  for (const g of groups.values()) {
    const settle = (o: (row: number) => RowOutcome) => g.rows.forEach((row) => settled.set(row, o(row)));
    if (g.onRequest) { settle((row) => ({ ...base, row, status: "SKIPPED", reason: "on_request" })); continue; }
    if (g.freightState === "NOT_OFFERED") { settle((row) => ({ ...base, row, status: "SKIPPED", reason: "not_offered" })); continue; }
    if (!g.freight) {
      const first = g.rows[0]!;
      const ref = cellRef(sheet.name, address(first, codeCol!));
      ctx.addOnce("INGEST_UNPARSEABLE_CELL", `row ${first}: charges with no '${long.freight}' freight row for the same lane, equipment and validity`, ref);
      settle((row) => ({ ...base, row, status: "REJECTED", code: "INGEST_UNPARSEABLE_CELL", cell: ref }));
      continue;
    }
    const f = g.freight;
    const pairs: [RateLineEnd, RateLineEnd][] = g.origins.flatMap((o) => g.destinations.map((d) => [o, d] as [RateLineEnd, RateLineEnd]));
    const ids: string[] = [];
    pairs.forEach(([origin, destination], k) => {
      const id = `${tariffId}:t${frame.index + 1}r${f.row}${pairs.length > 1 ? `s${k + 1}` : ""}`;
      ids.push(id);
      drafts.push({
        tariffId, table: frame.index, sheet: sheet.name, row: f.row, id, mode: tariff.mode!, carrier: g.carrier, priceKind: tariff.price_kind!,
        priority: tariff.priority ?? 0, origin, destination, ...(g.equipment ? { equipment: g.equipment } : {}),
        validFrom: g.validity.from, validTo: g.validity.to, validityCells: g.validity.cells,
        constants: { ...lineConstants(frame), ...(f.transit !== undefined ? { transit_days: f.transit } : {}) },
        charges: [f.charge, ...g.charges], included: [...g.included], cell: f.charge.cell,
      });
    });
    settle((row) => ({ ...base, row, status: "MAPPED", lines: ids }));
  }
  checkColumns(ctx, frame, readRows);
  const outcomes = frame.dataRows.map((row) => settled.get(row)!);
  return { drafts, outcomes, expired };
}
