import { createHash } from "node:crypto";
import { Dec } from "../money/dec.js";
import { AmountBoundError, chargeAmount, exponentOf, fromMajor, money, toDec, type Currency, type Money } from "../money/money.js";
import { convert, fxFreshness, FxMissingRateError, validateFx, type FxReceipt, type FxSnapshot } from "../money/fx.js";
import { teuOf, type IsoType } from "../places/equipment.js";
import type { PortGroups } from "../places/places.js";
import type { NormalizedCargo } from "../request/normalize.js";
import { addDays, dayNumber, maxDate, minDate } from "../time/dates.js";
import { ROAD_MODES, SHIPMENT_LEVEL, type ChargeDef, type RateLine, type Tariff, type TariffMode } from "../tariff/model.js";
import { toWire } from "./wire.js";
import { matchOffers, type MatchedLine, type Offer } from "../tariff/matcher.js";
import { modeModule, type ModeModule, type Quantities } from "../modes/modes.js";
import { appliesTo, lineSell, selectMarginRule, type MarginRule } from "../margin/margin.js";
import { airFreight } from "./air-breaks.js";
import { bandFreight } from "./road-bands.js";
import { fuelIndexProblem, fuelRate, type FuelIndex } from "./fuel.js";
import { roadOffer, tooLargeDetail, type RoadRefusal } from "./road-offers.js";
import { parseDoorKey } from "../places/postcodes.js";
import { lookupZone, noZoneDetail, zoneContains } from "../places/zones.js";
import type { RequestField } from "../request/schema.js";
import type { AirLineReceipt, ChargeLine, FuelReceipt, PricingResult, PricingTrace, RoadLineReceipt, RouteOption, UnpriceableReason } from "./types.js";

/**
 * The pricing engine: request + tariff snapshot + context → every priceable option with line-level
 * receipts, or a named reason why not. Pure and deterministic: same inputs ⇒ byte-identical wire
 * output (the guard depends on this).
 *
 * Per offer (spec §1, §5, §16): quantities → charges (one rounding each, then min/max clamp) →
 * shipment-level charges once (identical across composed lines) → margin (per line, on its own buy) →
 * per-currency subtotals → FX once per subtotal → minimum margin (a MARGIN_ADJ line) → validity and
 * transit → ordering.
 *
 * By mode:
 *  - Sea and barge: per container, TEU, W/M, m³, tonne or B/L, on the request's quantities.
 *  - Air (P1b): quantities per offer, with its rate line's volume divisor. Weight-break freight is rated
 *    by air-breaks.ts; per-kg charges use the physical chargeable weight or the half-kg gross, never the
 *    bumped rated weight (ASSUMPTIONS.md K17–K19).
 *  - Road groupage (LTL, P1b road): the chargeable weight is the rate line's (modes/road.ts) and banded
 *    freight is rated by road-bands.ts. Unknown stackability that changes an offer's weight makes the
 *    request ask for it; an offer over its line's limits is excluded (all of them → request_too_large).
 *  - Road full load (FTL): one truck at the lane's flat rate.
 *  - Road lanes: with no rate, the escalation names the door that has no zone ("no zone for DE 99999").
 *  - Diesel floater (FUEL_INDEX, road): the tenant's fuel index through the line's fuel rule (fuel.ts),
 *    a % of the line's fuel-bearing charges — sold at that % of their sells. A missing, stale or
 *    mismatched index is tariff_config_error.
 *  - Zone toll (PER_100KG_ZONE, road): the destination door's zone rate per 100 kg chargeable weight.
 */

export interface PricingContext {
  as_of: string;
  quote_currency: Currency;
  max_options: number;
  quote_validity_days: number;
  fx: FxSnapshot | null;
  margin_rules: readonly MarginRule[];
  /** The tenant's port groups — margin rules match on these only (tariff groups are for tariff
   *  matching), so the rule an offer gets never depends on which tariff it came from. */
  port_groups: PortGroups;
  /** Road: the tenant's fuel index snapshots, one per series (only read by a FUEL_INDEX charge). */
  fuel_indices?: readonly FuelIndex[];
  /** The company settings version this context was built from (hosted tenants, P3a-1), recorded on the trace so a
   *  receipt names the configuration it was priced with (invariants 2, 8). Absent offline: the trace has no key. */
  settings_version?: number;
}

export interface PriceInput {
  mode: TariffMode;
  origin: string;
  destination: string;
  cargo: NormalizedCargo;
  ready_date: string | null;
}

class Unpriceable extends Error {
  constructor(
    readonly reason: UnpriceableReason,
    detail: string,
  ) {
    super(detail);
  }
}

/** One offer cannot be priced (the others still may): a named reason, and a detail for the escalation
 *  when no offer prices. */
class OfferRejected extends Error {
  constructor(
    reason: string,
    readonly detail: string | null = null,
  ) {
    super(reason);
  }
}

const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function qtyFor(basis: ChargeDef["basis"], equipment: IsoType | null, q: Quantities): Dec {
  switch (basis) {
    case "PER_CONTAINER":
      return Dec.fromInt(equipment ? (q.containers[equipment] ?? 0) : 0);
    case "PER_TEU":
      return Dec.fromInt(equipment ? (q.containers[equipment] ?? 0) * teuOf(equipment) : 0);
    case "PER_SHIPMENT":
    case "PER_BL":
      return Dec.ONE;
    case "PER_WM":
      return q.revenue_tons ?? Dec.ZERO;
    case "PER_CBM":
      return q.volume_cbm ?? Dec.ZERO;
    case "PER_TON":
      return q.weight_tonnes ?? Dec.ZERO;
    case "PCT_OF":
      throw new Error("internal: PCT_OF quantity is its base amount");
    case "PER_KG_CHARGEABLE":
      return airOf(q).chargeable_kg;
    case "PER_KG_GROSS":
      return airOf(q).gross_kg;
    case "PER_TRUCK":
      return Dec.ONE;
    case "WEIGHT_BAND":
    case "FUEL_INDEX":
    case "PER_100KG_ZONE":
      throw new Error(`internal: ${basis} is rated by its own rule`);
  }
}

/** Per-kg bases are valid only on AIR lines (tariff load), whose quantities always carry `air`. */
function airOf(q: Quantities): NonNullable<Quantities["air"]> {
  if (!q.air) throw new Error("internal: a per-kg charge without air quantities");
  return q.air;
}

function clamp(amount: Money, ch: ChargeDef): { amount: Money; clamped: "min" | "max" | null } {
  if (ch.min && amount.minor < ch.min.minor) return { amount: ch.min, clamped: "min" };
  if (ch.max && amount.minor > ch.max.minor) return { amount: ch.max, clamped: "max" };
  return { amount, clamped: null };
}

/** One charge rated, before margin: its quantity, the rate applied, the amount (one rounding, then the
 *  charge's own clamp or rule) and the facts that explain it. */
interface Rated {
  qty: Dec;
  /** The rate applied: the charge's rate, or the weight break's, band's, floater's or zone's. */
  rate: Dec;
  amount: Money;
  clamped: "min" | "max" | null;
  /** Weight-break air freight only. */
  weight_break: AirLineReceipt["weight_break"];
  /** Road-rated charges only (banded freight, the floater, a zone toll). The floater's sell base is known
   *  only after margin (chargeLines). */
  road: Pick<RoadLineReceipt, "band" | "toll"> & { fuel: Omit<FuelReceipt, "sell_base"> | null };
}

interface RawLine extends Rated {
  ml: MatchedLine;
  ch: ChargeDef;
  equipment: IsoType | null;
}

/** What road charges read beyond the quantities: the quote date, the fuel indices, the destination. */
interface RoadEnv {
  as_of: string;
  fuel_indices: readonly FuelIndex[];
  destination: string;
}

const NO_ROAD: Rated["road"] = { band: null, fuel: null, toll: null };

/** rate × qty, rounded once, then the charge's min/max. */
function plain(ch: ChargeDef, qty: Dec, rate: Dec = ch.rate): Rated {
  const c = clamp(chargeAmount(rate, qty, ch.currency), ch);
  return { qty, rate, amount: c.amount, clamped: c.clamped, weight_break: null, road: NO_ROAD };
}

/** Weight-break air freight: the break, its rated weight and M from air-breaks.ts (no max: load). */
function weightBreakFreight(ch: ChargeDef, line: RateLine, q: Quantities): Rated {
  const f = airFreight(ch, airOf(q).chargeable_kg, line.higher_break_rule ?? true);
  return {
    qty: f.choice.rated_kg,
    rate: f.choice.rate,
    amount: f.amount,
    clamped: f.minimum_applied ? "min" : null,
    weight_break: { break_min_kg: f.choice.break_min_kg, rated_kg: f.choice.rated_kg, minimum_applied: f.minimum_applied },
    road: NO_ROAD,
  };
}

/** Banded groupage freight: band, chained floor and minimum from road-bands.ts (no max: load). */
function bandedFreight(ch: ChargeDef, q: Quantities): Rated {
  if (!q.road) throw new Error("internal: banded freight without road quantities");
  const f = bandFreight(ch, q.road.chargeable_kg);
  const band = {
    from_kg: f.band.from_kg, to_kg: f.band.to_kg, basis: f.band.basis,
    floor_applied: f.floor_applied, minimum_applied: f.minimum_applied,
  };
  const clamped = f.floor_applied || f.minimum_applied ? "min" : null;
  return { qty: f.qty, rate: f.band.rate, amount: f.amount, clamped, weight_break: null, road: { ...NO_ROAD, band } };
}

/** The diesel floater: the index through the fuel rule, as a % of the line's fuel-bearing amounts
 *  (rated before it: load order). */
function floater(ch: ChargeDef, line: RateLine, amounts: ReadonlyMap<string, Money>, env: RoadEnv): Rated {
  const rule = ch.fuel!;
  const found = env.fuel_indices.filter((x) => x.series === rule.series);
  if (found.length > 1) throw new Unpriceable("tariff_config_error", `fuel index '${rule.series}' is configured more than once`);
  const index = found[0];
  const problem = fuelIndexProblem(rule, index, ch.id, env.as_of);
  if (problem || !index) throw new Unpriceable("tariff_config_error", problem ?? "internal: no fuel index");
  const r = fuelRate(rule, index.value);
  // A row the table does not have is this tariff's gap or edge: only this offer is refused (review A M4).
  if (r.kind === "no_row") {
    const where = r.gap
      ? `falls between rows ${r.gap.after} and ${r.gap.before} of charge '${ch.id}', and the table states no rule for it`
      : `is outside the table of charge '${ch.id}'`;
    const reason = r.gap ? "fuel_index_between_rows" : "fuel_index_outside_table";
    throw new OfferRejected(reason, `fuel index ${index.value} ${index.unit} ${where}`);
  }
  const base = line.charges.filter((c) => c.fuel_bearing).reduce((acc, c) => acc + (amounts.get(c.id)?.minor ?? 0n), 0n);
  const rated = plain(ch, Dec.of(base, exponentOf(ch.currency)), Dec.of(r.pct.coef, r.pct.scale + 2).trimmed()); // % → fraction
  const fuel = {
    series: rule.series, index_value: index.value, unit: index.unit, period: index.period, as_of: index.as_of,
    rule: rule.kind, row: r.row, steps: r.steps, between_rows: r.between_rows, pct: r.pct,
  };
  return { ...rated, road: { ...NO_ROAD, fuel } };
}

/** A zone toll: the destination door's zone in the charge's table, its rate per 100 kg CW (pro rata). */
function zoneToll(ch: ChargeDef, tariff: Tariff, q: Quantities, env: RoadEnv): Rated {
  if (!q.road) throw new Error("internal: a zone toll without road quantities");
  const zr = ch.zone_rates!;
  const door = parseDoorKey(env.destination);
  const found = door ? lookupZone(tariff.zone_tables[zr.table]!, door) : null;
  if (!found || found.kind === "none") {
    const missing = found ? found.detail : `no door ${env.destination}`;
    throw new Unpriceable("tariff_config_error", `toll zone table '${zr.table}' of charge '${ch.id}' has ${missing}`);
  }
  const zone = found.zone.id;
  const perHundredKg = Dec.of(q.road.chargeable_kg.coef, q.road.chargeable_kg.scale + 2).trimmed();
  return { ...plain(ch, perHundredKg, zr.rates[zone]!), road: { ...NO_ROAD, toll: { zone_table: zr.table, zone } } };
}

/** One per-line charge of an offer; `amounts` holds the line's charges rated so far (load order puts
 *  every charge after the ones it is a percentage of). */
function rateCharge(
  ch: ChargeDef,
  ml: MatchedLine,
  tariff: Tariff,
  q: Quantities,
  amounts: ReadonlyMap<string, Money>,
  env: RoadEnv,
): Rated {
  switch (ch.basis) {
    case "PER_KG_CHARGEABLE":
      return ch.breaks.length > 0 ? weightBreakFreight(ch, ml.line, q) : plain(ch, qtyFor(ch.basis, ml.equipment, q));
    case "WEIGHT_BAND":
      return bandedFreight(ch, q);
    case "FUEL_INDEX":
      return floater(ch, ml.line, amounts, env);
    case "PER_100KG_ZONE":
      return zoneToll(ch, tariff, q, env);
    case "PCT_OF": {
      const base = ch.percent_of.reduce((acc, id) => acc + (amounts.get(id)?.minor ?? 0n), 0n);
      return plain(ch, Dec.of(base, exponentOf(ch.currency)));
    }
    default:
      return plain(ch, qtyFor(ch.basis, ml.equipment, q));
  }
}

/** Evaluate every charge of an offer (before margin). */
function evaluateOffer(offer: Offer, q: Quantities, env: RoadEnv): RawLine[] {
  const out: RawLine[] = [];
  for (const ml of offer.lines) {
    const amounts = new Map<string, Money>();
    for (const ch of ml.line.charges) {
      if (SHIPMENT_LEVEL.has(ch.basis)) continue;
      const rated = rateCharge(ch, ml, offer.tariff, q, amounts, env);
      amounts.set(ch.id, rated.amount);
      out.push({ ml, ch, equipment: ml.equipment, ...rated });
    }
  }
  // Shipment-level charges: once per offer, and only if every composed line defines them identically.
  const sets = offer.lines.map((ml) =>
    ml.line.charges.filter((c) => SHIPMENT_LEVEL.has(c.basis)).map((c) => c.canonical).sort().join("\u0000"),
  );
  if (sets.some((s) => s !== sets[0])) throw new OfferRejected("inconsistent_offer");
  const first = offer.lines[0]!;
  for (const ch of first.line.charges) {
    if (!SHIPMENT_LEVEL.has(ch.basis)) continue;
    out.push({ ml: first, ch, equipment: null, ...plain(ch, Dec.ONE) });
  }
  return out;
}

function receiptFor(t: Tariff, rl: (Omit<RawLine, "road"> & Pick<Sale, "road">) | null, chargeId: string, marginRuleId: string | null, q?: Quantities) {
  return {
    tariff_id: t.id,
    tariff_version: t.version,
    content_hash: t.content_hash,
    rate_line_id: rl ? rl.ml.line.id : null,
    charge_id: chargeId,
    source_ref: rl ? rl.ml.line.source_ref : null,
    margin_rule_id: marginRuleId,
    rounding: "HALF_AWAY_FROM_ZERO" as const,
    // Only air lines carry the key: sea receipts keep their exact previous shape.
    ...(rl && q?.air ? { air: { ...q.air, weight_break: rl.weight_break } } : {}),
    // Likewise road: every LTL line (its CW), and any line with road facts (an FTL floater).
    ...(rl && (q?.road || rl.road.band || rl.road.fuel || rl.road.toll) ? { road: { cw: q?.road ?? null, ...rl.road } } : {}),
  };
}

/** How one rated line is sold: its sell, the road facts its receipt states, and whether the margin rule
 *  set the sell. */
interface Sale {
  sell: Money;
  road: Pick<RoadLineReceipt, "band" | "fuel" | "toll">;
  ruled: boolean;
}

/**
 * An offer's rated lines, sold: each under the margin rule on its own amount — except the diesel floater,
 * sold at its % of the sells of its line's fuel-bearing charges, rounded once, so the % the customer reads
 * holds on the freight they see (P1b road final review). The floater's receipt states that sell base and
 * names the rule when the rule marked up a charge of the base.
 */
function sales(raw: readonly RawLine[], rule: MarginRule | null): Sale[] {
  const ruled = (r: RawLine) => rule !== null && rule.kind !== "FLAT" && appliesTo(rule, r.ch.category);
  const own = raw.map((r) => (rule ? lineSell(r.amount, r.ch.category, rule) : r.amount));
  return raw.map((r, i) => {
    const fuel = r.road.fuel;
    if (!fuel) return { sell: own[i]!, road: { ...r.road, fuel: null }, ruled: ruled(r) };
    const base = raw.flatMap((x, j) => (x.ml === r.ml && x.ch.fuel_bearing ? [j] : []));
    const sell_base = money(base.reduce((acc, j) => acc + own[j]!.minor, 0n), r.ch.currency);
    return {
      sell: chargeAmount(r.rate, toDec(sell_base), r.ch.currency),
      road: { ...r.road, fuel: { ...fuel, sell_base } },
      ruled: base.some((j) => ruled(raw[j]!)),
    };
  });
}

function chargeLines(tariff: Tariff, raw: readonly RawLine[], rule: MarginRule | null, priceKind: "BUY" | "SELL", q: Quantities): ChargeLine[] {
  const sold = sales(raw, rule);
  return raw.map((r, i) => {
    const sale = sold[i]!;
    return {
      id: `${r.ml.line.id}:${r.ch.id}`,
      code: r.ch.code,
      description: r.ch.description,
      category: r.ch.category,
      basis: r.ch.basis,
      equipment: r.equipment,
      qty: r.qty,
      rate: r.rate,
      buy: priceKind === "BUY" ? r.amount : null,
      sell: sale.sell,
      clamped: r.clamped,
      receipt: receiptFor(tariff, { ...r, road: sale.road }, r.ch.id, sale.ruled ? rule!.id : null, q),
    };
  });
}

/**
 * Why a road lane has no rate: a door in no zone of the zone tables of this mode's tariffs ("no zone for
 * DE 99999"), else no line between the two doors' zones (FTL: no lane rate, never per km — D11).
 */
function roadNoRateDetail(input: PriceInput, tariffs: readonly Tariff[]): string {
  const withMode = tariffs.filter((t) => t.lines.some((l) => l.mode === input.mode));
  for (const key of [input.origin, input.destination]) {
    const door = parseDoorKey(key);
    if (door && !withMode.some((t) => Object.values(t.zones).some((z) => zoneContains(z, door)))) return noZoneDetail(door);
  }
  return `no ${input.mode === "FTL" ? "FTL lane rate" : `${input.mode} rate`} for ${input.origin} → ${input.destination}`;
}

function subtotals(lines: readonly ChargeLine[], pick: (l: ChargeLine) => Money | null): Map<Currency, bigint> {
  const m = new Map<Currency, bigint>();
  for (const l of lines) {
    const v = pick(l);
    if (v) m.set(v.currency, (m.get(v.currency) ?? 0n) + v.minor);
  }
  return new Map([...m.entries()].sort(([a], [b]) => cmpStr(a, b)));
}

/** Bad data a validating helper rejected: a plain Error (money, decimal and date helpers throw those),
 *  not an "internal:" invariant. Anything else — a TypeError, RangeError, other subclass, non-Error — is
 *  a bug in the code, not the tenant's data (review R3). */
function isDataError(err: unknown): err is Error {
  return err instanceof Error && Object.getPrototypeOf(err) === Error.prototype && !err.message.startsWith("internal");
}

/**
 * Pricing is pure code over validated tenant data: any throw inside it is bad data or a bug, never an
 * infrastructure fault, so retrying cannot help — it becomes a named tariff_config_error (review R1).
 * A bug is labelled as one ("internal pricing error (TypeError)") and handed to `onInternalError` so the
 * caller can log its stack; the detail never carries a bug's message (review R3).
 */
export function price(
  input: PriceInput,
  tariffs: readonly Tariff[],
  ctx: PricingContext,
  onInternalError?: (err: unknown) => void,
): PricingResult {
  try {
    return priceOrThrow(input, tariffs, ctx);
  } catch (err) {
    let detail: string;
    if (isDataError(err)) detail = `pricing failed on the tenant's data: ${err.message.slice(0, 200)}`;
    else {
      detail = `internal pricing error (${err instanceof Error ? err.name : typeof err})`;
      onInternalError?.(err);
    }
    const trace: PricingTrace = {
      as_of: ctx.as_of, ...pricingDate(ctx.as_of, input.ready_date), considered: 0, excluded: [], margin_rule_ids: [], fx_age_days: null,
      ...settingsVersion(ctx),
    };
    return { kind: "unpriceable", reason: "tariff_config_error", detail, trace };
  }
}

/**
 * The pricing date (ASSUMPTIONS.md H4, owner decision 2026-11-28): carriers price on the shipping date,
 * so a rate line must be valid on the cargo ready date when the request states one on or after the
 * quote date; otherwise — no ready date, or one already past — on the as-of. Only that date is checked.
 * FX and the fuel index are still taken at quoting time (their freshness is measured from the as-of).
 */
/** The date a request is priced on: the cargo ready date when it is on or after the quote date, else the quote
 *  date (ASSUMPTIONS H4). Exported so tariff sources read the snapshot in effect on the same date. */
export function pricingDate(asOf: string, ready: string | null): Pick<PricingTrace, "pricing_date" | "pricing_date_source"> {
  return ready !== null && ready >= asOf ? { pricing_date: ready, pricing_date_source: "ready_date" } : { pricing_date: asOf, pricing_date_source: "as_of" };
}

/** The trace's settings version: present only when the context names one (hosted), so offline traces are unchanged. */
function settingsVersion(ctx: PricingContext): Pick<PricingTrace, "settings_version"> {
  return ctx.settings_version !== undefined ? { settings_version: ctx.settings_version } : {};
}

function priceOrThrow(input: PriceInput, tariffs: readonly Tariff[], ctx: PricingContext): PricingResult {
  const { pricing_date, pricing_date_source } = pricingDate(ctx.as_of, input.ready_date);
  const trace: PricingTrace = {
    as_of: ctx.as_of,
    pricing_date,
    pricing_date_source,
    considered: 0,
    excluded: [],
    margin_rule_ids: [],
    fx_age_days: null,
    ...settingsVersion(ctx),
  };
  const fail = (reason: UnpriceableReason, detail: string): PricingResult => ({ kind: "unpriceable", reason, detail, trace });
  // Context validation: an option count below one is a tenant configuration error, never clamped
  // silently (the guard would then disagree with what is presented — close-out A7).
  if (!Number.isInteger(ctx.max_options) || ctx.max_options < 1) {
    return fail("tariff_config_error", `max_options must be a whole number ≥ 1 (got ${ctx.max_options})`);
  }

  const mod = modeModule(input.mode);
  if (!mod) return fail("out_of_scope_mode", `no pricing module for ${input.mode}`);
  const missing = mod.missingFields(input.cargo);
  if (missing.length > 0) return fail("missing_required_field", missing.join(","));
  const quantities = mod.quantities(input.cargo);
  const equipment = (Object.keys(quantities.containers) as IsoType[]).sort(cmpStr);

  const match = matchOffers(tariffs, {
    mode: input.mode,
    origin: input.origin,
    destination: input.destination,
    equipment,
    pricing_date,
  });
  trace.considered = match.trace.considered;
  trace.excluded = [...match.trace.excluded];
  const road = ROAD_MODES.has(input.mode);
  if (match.kind === "none") {
    const detail = road && match.reason === "out_of_scope_lane"
      ? roadNoRateDetail(input, tariffs)
      : `no usable rate for ${input.origin}→${input.destination}`;
    return fail(match.reason, detail);
  }
  if (match.kind === "ambiguous") return fail("ambiguous_request", match.groups.map((g) => `${g.key}: ${g.line_ids.join("|")}`).join("; "));
  if (match.kind === "capacity") return fail("pricing_capacity_exceeded", "too many candidate offers");

  const env: OfferEnv = { input, ctx, mod, quantities, inQuote: quoteConverter(ctx, trace) };
  const candidates: RouteOption[] = [];
  const marginRuleIds = new Set<string>();
  /** Road offers refused before rating (gauge, groupage limits, truck capacity, a stackability question). */
  const refusals: RoadRefusal[] = [];
  /** Offers refused while rating, with a detail (a fuel index the table has no row for). */
  const rejections: { reason: string; detail: string }[] = [];
  for (const offer of match.offers) {
    const out = priceOffer(offer, env);
    if (out.kind !== "refused" && out.rule) {
      marginRuleIds.add(out.rule.id);
      trace.margin_rule_ids = [...marginRuleIds].sort(cmpStr);
    }
    switch (out.kind) {
      case "priced":
        candidates.push(out.option);
        break;
      case "refused":
        refusals.push(out.refusal);
        trace.excluded.push({ key: offer.key, reason: out.refusal.reason });
        break;
      case "excluded":
        trace.excluded.push({ key: offer.key, reason: out.reason });
        if (out.detail) rejections.push({ reason: out.reason, detail: out.detail });
        break;
      case "unpriceable":
        trace.excluded.push({ key: offer.key, reason: out.reason });
        return fail(out.reason, out.detail);
    }
  }

  trace.margin_rule_ids = [...marginRuleIds].sort(cmpStr);
  // Stackability is asked whenever it decides some offer's weight: quoting the others would hide an option.
  const question = refusals.find((r) => r.reason === "stackability_decisive");
  if (question) {
    const missing_fields: RequestField[] = ["stackable"];
    return { kind: "unpriceable", reason: "missing_required_field", missing_fields, detail: question.detail, trace };
  }
  if (candidates.length === 0) {
    const failures = trace.excluded.filter((x) => match.offers.some((o) => o.key === x.key));
    const none: NoOption = { refusals, rejections, failures, excluded: trace.excluded };
    const why = NO_OPTION_PRECEDENCE.find((rule) => rule.holds(none))!.escalate(none);
    return fail(why.reason, why.detail);
  }
  candidates.sort(
    (a, b) =>
      (a.totals.quote.minor < b.totals.quote.minor ? -1 : a.totals.quote.minor > b.totals.quote.minor ? 1 : 0) ||
      cmpStr(a.carrier, b.carrier) ||
      cmpStr(a.id, b.id),
  );
  return {
    kind: "priced",
    quote_currency: ctx.quote_currency,
    candidates,
    presented: candidates.slice(0, ctx.max_options).map((c) => c.id),
    trace,
  };
}

// ── One offer ─────────────────────────────────────────────────────────────────────────────────

/** Sums lines per currency and converts each subtotal into the quote currency (with its receipt). */
type InQuote = (lines: readonly ChargeLine[], pick: (l: ChargeLine) => Money | null, kind: "BUY" | "SELL", receipts: FxReceipt[]) => bigint;

/** What every offer of the request is priced against. */
interface OfferEnv {
  input: PriceInput;
  ctx: PricingContext;
  mod: ModeModule;
  /** The mode's quantities for the request (an offer's rate line may refine them). */
  quantities: Quantities;
  inQuote: InQuote;
}

/**
 * ONE conversion per currency subtotal (spec §6). The FX snapshot is validated lazily — only when some
 * option needs a conversion — and its age goes on the trace. No snapshot, an invalid or stale one, or a
 * missing rate is Unpriceable; a bound overflow stays an AmountBoundError.
 */
function quoteConverter(ctx: PricingContext, trace: PricingTrace): InQuote {
  let checked = false;
  const snapshot = (): FxSnapshot => {
    if (!ctx.fx) throw new Unpriceable("fx_missing_rate", "a currency conversion is needed but no FX snapshot is configured");
    if (!checked) {
      const errors = validateFx(ctx.fx);
      if (errors.length > 0) throw new Unpriceable("fx_invalid", errors.join("; "));
      const fresh = fxFreshness(ctx.fx, ctx.as_of);
      if (fresh !== "ok") throw new Unpriceable("fx_invalid", `FX snapshot of ${ctx.fx.as_of} is ${fresh} relative to ${ctx.as_of}`);
      trace.fx_age_days = dayNumber(ctx.as_of) - dayNumber(ctx.fx.as_of);
      checked = true;
    }
    return ctx.fx;
  };
  const convertSubtotal = (minor: bigint, from: Currency, kind: "BUY" | "SELL", receipts: FxReceipt[]): bigint => {
    if (from === ctx.quote_currency) return minor;
    try {
      const r = convert(money(minor, from), ctx.quote_currency, snapshot(), kind);
      if (r.receipt) receipts.push(r.receipt);
      return r.money.minor;
    } catch (e) {
      if (e instanceof FxMissingRateError) throw new Unpriceable("fx_missing_rate", e.message);
      throw e;
    }
  };
  return (lines, pick, kind, receipts) =>
    [...subtotals(lines, pick)].reduce((acc, [ccy, minor]) => acc + convertSubtotal(minor, ccy, kind, receipts), 0n);
}

/** What became of one offer. `rule` is the margin rule it was given, when it got that far: the trace
 *  names every rule selected, also for an offer that failed afterwards. */
type OfferOutcome =
  | { kind: "priced"; option: RouteOption; rule: MarginRule | null }
  /** Refused before rating: too large for the road line, or a stackability question. */
  | { kind: "refused"; refusal: RoadRefusal }
  /** Not priceable; other offers still may be. A `detail` is a rejection the escalation states. */
  | { kind: "excluded"; reason: string; detail: string | null; rule: MarginRule | null }
  /** Stops the whole request: the tenant's tariff, fuel or FX data is unusable. */
  | { kind: "unpriceable"; reason: UnpriceableReason; detail: string; rule: MarginRule | null };

/** One offer, end to end: what its line can carry, its charges, its margin rule, then the sold option. */
function priceOffer(offer: Offer, env: OfferEnv): OfferOutcome {
  const { input, ctx } = env;
  let rule: MarginRule | null = null;
  try {
    // Rate-line data shapes the quantities: an air line's volume divisor, an LTL line's chargeable weight.
    const line0 = offer.lines[0]!.line;
    const road = ROAD_MODES.has(line0.mode) ? roadOffer(input.cargo, env.quantities, line0) : null;
    if (road?.kind === "refused") return { kind: "refused", refusal: road.refusal };
    const divisor = line0.volume_divisor;
    const q = road ? road.quantities : divisor ? env.mod.quantities(input.cargo, { volume_divisor: divisor }) : env.quantities;
    const raw = evaluateOffer(offer, q, { as_of: ctx.as_of, fuel_indices: ctx.fuel_indices ?? [], destination: input.destination });
    if (line0.price_kind === "BUY") {
      const found = marginRuleFor(input, ctx);
      if (found.kind === "none") return { kind: "excluded", reason: found.reason, detail: null, rule: null };
      rule = found.rule;
    }
    const sold = sellOffer(offer, q, raw, rule, env);
    return sold.kind === "option" ? { kind: "priced", option: sold.option, rule } : { kind: "excluded", reason: sold.reason, detail: null, rule };
  } catch (e) {
    if (e instanceof OfferRejected) return { kind: "excluded", reason: e.message, detail: e.detail, rule };
    if (e instanceof AmountBoundError) return { kind: "excluded", reason: "amount_out_of_bound", detail: null, rule };
    if (e instanceof Unpriceable) return { kind: "unpriceable", reason: e.reason, detail: e.message, rule };
    throw e;
  }
}

/** The tenant's margin rule for a BUY offer — matched on the tenant's port groups only — or why it has none. */
function marginRuleFor(input: PriceInput, ctx: PricingContext): { kind: "rule"; rule: MarginRule } | { kind: "none"; reason: string } {
  const sel = selectMarginRule(ctx.margin_rules, { mode: input.mode, origin: input.origin, destination: input.destination, groups: ctx.port_groups });
  switch (sel.kind) {
    case "rule":
      return { kind: "rule", rule: sel.rule };
    case "none":
      return { kind: "none", reason: "no_margin_rule" };
    case "ambiguous":
      return { kind: "none", reason: `ambiguous_margin_rule:${sel.rule_ids.join("|")}` };
    case "invalid":
      return { kind: "none", reason: "invalid_margin_rule" };
  }
}

/** An engine-generated margin line (a FLAT service fee, or the minimum-margin top-up). */
function marginLine(offer: Offer, rule: MarginRule | null, code: "MARGIN_FLAT" | "MARGIN_ADJ", description: string, sell: Money): ChargeLine {
  return {
    id: `${offer.key}:${code}`,
    code,
    description,
    category: "MARGIN",
    basis: "MARGIN",
    equipment: null,
    qty: Dec.ONE,
    rate: toDec(sell),
    buy: null,
    sell,
    clamped: null,
    receipt: receiptFor(offer.tariff, null, code, rule ? rule.id : null),
  };
}

/**
 * A rated offer sold: its charge lines, a FLAT fee or minimum-margin line, totals (one FX conversion per
 * currency subtotal), validity, transit and the id that hashes it all — or why it cannot be sold.
 */
function sellOffer(
  offer: Offer,
  q: Quantities,
  raw: readonly RawLine[],
  rule: MarginRule | null,
  env: OfferEnv,
): { kind: "option"; option: RouteOption } | { kind: "excluded"; reason: "min_margin_currency_mismatch" } {
  const { input, ctx } = env;
  const priceKind = offer.lines[0]!.line.price_kind;
  const lines = chargeLines(offer.tariff, raw, rule, priceKind, q);
  const adjustments: ChargeLine[] = [];
  if (rule && rule.kind === "FLAT" && rule.currency) {
    adjustments.push(marginLine(offer, rule, "MARGIN_FLAT", "Service fee", fromMajor(rule.value.toString(), rule.currency)));
  }

  const fx_conversions: FxReceipt[] = [];
  const all = () => [...lines, ...adjustments];
  // A FLAT fee joins its currency's subtotal before it is converted. A FLAT rule cannot carry a minimum
  // margin (validateMarginRule), so whenever one applies below, the subtotals hold the BUY-derived lines
  // only (spec §16.2).
  let quoteMinor = env.inQuote(all(), (l) => l.sell, "SELL", fx_conversions);
  if (rule?.min_margin) {
    if (rule.min_margin.currency !== ctx.quote_currency) return { kind: "excluded", reason: "min_margin_currency_mismatch" };
    const buyQuote = env.inQuote(lines, (l) => l.buy, "BUY", fx_conversions);
    const shortfall = rule.min_margin.minor - (quoteMinor - buyQuote);
    if (shortfall > 0n) {
      adjustments.push(marginLine(offer, rule, "MARGIN_ADJ", "Minimum service charge", money(shortfall, ctx.quote_currency)));
      quoteMinor += shortfall;
    }
  }

  const by_currency = [...subtotals(all(), (l) => l.sell).entries()].map(([ccy, minor]) => money(minor, ccy));
  const ends = offer.lines.flatMap((ml) => [ml.line.valid_to, ml.tariff.valid_to]);
  const valid_until = ends.reduce(minDate, addDays(ctx.as_of, ctx.quote_validity_days));
  // A line starts no earlier than its tariff (load), so the lines' latest start is the option's.
  const rates_valid_from = offer.lines.map((ml) => ml.line.valid_from).reduce(maxDate);
  const transits = offer.lines.map((ml) => ml.line.transit_days);
  const transit_days = transits.every((t) => t !== null) ? Math.max(...(transits as number[])) : null;
  const option: Omit<RouteOption, "id"> = {
    offer_key: offer.key,
    carrier: offer.carrier,
    tariff_id: offer.tariff.id,
    price_kind: priceKind,
    legs: [{ mode: input.mode, origin: input.origin, destination: input.destination, quantities: q, lines }],
    adjustments,
    totals: { by_currency, quote: money(quoteMinor, ctx.quote_currency) },
    fx_conversions,
    transit_days,
    valid_until,
    // Only a forward rate carries the key: every other option keeps its exact previous shape and id.
    ...(rates_valid_from > ctx.as_of ? { rates_valid_from } : {}),
  };
  // The id hashes the whole commercial option (tariff hash, quantities, lines, totals, FX, validity).
  const id = createHash("sha256").update(JSON.stringify(toWire({ tariff_hash: offer.tariff.content_hash, option }))).digest("hex");
  return { kind: "option", option: { id, ...option } };
}

// ── When no offer prices ──────────────────────────────────────────────────────────────────────

/** What the offers came to when none priced. */
interface NoOption {
  refusals: readonly RoadRefusal[];
  rejections: readonly { reason: string; detail: string }[];
  /** The trace exclusions of the matched offers (the matcher's own exclusions left out). */
  failures: readonly { key: string; reason: string }[];
  /** Every trace exclusion, for the last resort's detail. */
  excluded: readonly { key: string; reason: string }[];
}

const TOO_LARGE = new Set<string>(["gauge", "groupage_limit", "truck_capacity"]);

/**
 * Why no offer priced, most specific first — the first rule that holds names the escalation:
 *  1. every offer was refused as too large for its road line → request_too_large, stating the shipment
 *     and every rate's limits (asking would not help);
 *  2. every offer has an amount beyond the money bound → pricing_capacity_exceeded (a limit, not bad data);
 *  3. every offer was rejected with a named cause (a fuel index the table has no row for) →
 *     tariff_config_error stating those causes;
 *  4. anything else → tariff_config_error listing each offer's reason.
 * (A stackability question is decided before this list, whether or not other offers priced.)
 */
const NO_OPTION_PRECEDENCE: readonly { holds: (n: NoOption) => boolean; escalate: (n: NoOption) => { reason: UnpriceableReason; detail: string } }[] = [
  {
    holds: (n) => n.refusals.length > 0 && n.failures.every((x) => TOO_LARGE.has(x.reason)),
    escalate: (n) => ({ reason: "request_too_large", detail: tooLargeDetail(n.refusals) }),
  },
  {
    holds: (n) => n.failures.length > 0 && n.failures.every((x) => x.reason === "amount_out_of_bound"),
    escalate: () => ({ reason: "pricing_capacity_exceeded", detail: "an amount exceeds the supported maximum" }),
  },
  {
    holds: (n) => n.rejections.length > 0 && n.failures.every((x) => n.rejections.some((r) => r.reason === x.reason)),
    escalate: (n) => ({ reason: "tariff_config_error", detail: [...new Set(n.rejections.map((r) => r.detail))].join("; ") }),
  },
  {
    holds: () => true,
    escalate: (n) => ({ reason: "tariff_config_error", detail: `rates matched but every offer was invalid: ${n.excluded.map((x) => `${x.key}=${x.reason}`).join(", ")}` }),
  },
];
