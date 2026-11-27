import { createHash } from "node:crypto";
import { Dec } from "../money/dec.js";
import { AmountBoundError, chargeAmount, exponentOf, fromMajor, money, toDec, type Currency, type Money } from "../money/money.js";
import { convert, fxFreshness, FxMissingRateError, validateFx, type FxReceipt, type FxSnapshot } from "../money/fx.js";
import { teuOf, type IsoType } from "../places/equipment.js";
import type { PortGroups } from "../places/places.js";
import type { NormalizedCargo } from "../request/normalize.js";
import { addDays, dayNumber, maxDate, minDate } from "../time/dates.js";
import { ROAD_MODES, SHIPMENT_LEVEL, type ChargeDef, type GroupageLimits, type RateLine, type Tariff, type TariffMode } from "../tariff/model.js";
import { toWire } from "./wire.js";
import { matchOffers, type MatchedLine, type Offer } from "../tariff/matcher.js";
import { modeModule, type Quantities } from "../modes/modes.js";
import { appliesTo, lineSell, selectMarginRule, type MarginRule } from "../margin/margin.js";
import { airFreight } from "./air-breaks.js";
import { bandFreight } from "./road-bands.js";
import { fuelIndexProblem, fuelRate, type FuelIndex } from "./fuel.js";
import { roadChargeableWeight, type RoadQuantities } from "../modes/road.js";
import { parseDoorKey } from "../places/postcodes.js";
import { lookupZone, noZoneDetail, zoneContains } from "../places/zones.js";
import type { RequestField } from "../request/schema.js";
import type { AirLineReceipt, ChargeLine, PricingResult, PricingTrace, RoadLineReceipt, RouteOption, UnpriceableReason } from "./types.js";

/**
 * The pricing engine: request + tariff snapshot + context → every priceable option with line-level
 * receipts, or a named reason why not. Pure and deterministic: same inputs ⇒ byte-identical wire
 * output (the guard depends on this). Sequence per offer (spec §1, §5, §16):
 *   quantities → charges (one rounding each, then min/max clamp) → shipment-level charges once (must be
 *   identical across composed lines) → margin (per line, on own buy) → per-currency subtotals →
 *   FX once per subtotal → minimum margin (separate MARGIN_ADJ line) → validity, transit → ordering.
 * Air (P1b): quantities are computed per offer with its rate line's volume divisor; a weight-break
 * freight charge is rated by air-breaks.ts; per-kg charges use the physical chargeable weight or the
 * half-kg gross, never the bumped rated weight (ASSUMPTIONS.md K17–K19).
 * Road (P1b road): an LTL offer's chargeable weight is its rate line's (modes/road.ts); an offer whose
 * CW depends on unknown stackability makes the request ask for it, one above its groupage limits is
 * excluded (all excluded → request_too_large); banded freight is rated by road-bands.ts. FTL is a flat
 * rate per truck. A road lane with no rate names the door that has no zone ("no zone for DE 99999").
 * The diesel floater (FUEL_INDEX) is the tenant's fuel index through the line's fuel rule (fuel.ts), as
 * a % of the line's fuel-bearing charges; a zone toll (PER_100KG_ZONE) is the destination door's zone
 * rate per 100 kg chargeable weight. A missing, stale or mismatched index is tariff_config_error.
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

class OfferRejected extends Error {}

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

interface RawLine {
  ml: MatchedLine;
  ch: ChargeDef;
  equipment: IsoType | null;
  qty: Dec;
  /** The rate applied: the charge's rate, or the weight break's. */
  rate: Dec;
  amount: Money;
  clamped: "min" | "max" | null;
  weight_break: AirLineReceipt["weight_break"];
  band: RoadLineReceipt["band"];
  fuel: RoadLineReceipt["fuel"];
  toll: RoadLineReceipt["toll"];
}

/** What road charges read beyond the quantities: the quote date, the fuel indices, the destination. */
interface RoadEnv {
  as_of: string;
  fuel_indices: readonly FuelIndex[];
  destination: string;
}

const NO_ROAD_FACTS = { band: null, fuel: null, toll: null } as const;

/** The diesel floater: the index through the fuel rule, as a % of the line's fuel-bearing amounts. */
function floater(ch: ChargeDef, line: RateLine, amounts: ReadonlyMap<string, Money>, env: RoadEnv): { qty: Dec; rate: Dec; fuel: NonNullable<RoadLineReceipt["fuel"]> } {
  const rule = ch.fuel!;
  const found = env.fuel_indices.filter((x) => x.series === rule.series);
  if (found.length > 1) throw new Unpriceable("tariff_config_error", `fuel index '${rule.series}' is configured more than once`);
  const index = found[0];
  const problem = fuelIndexProblem(rule, index, ch.id, env.as_of);
  if (problem || !index) throw new Unpriceable("tariff_config_error", problem ?? "internal: no fuel index");
  const r = fuelRate(rule, index.value);
  if (!r) throw new Unpriceable("tariff_config_error", `fuel index ${index.value} ${index.unit} is outside the table of charge '${ch.id}'`);
  const base = line.charges.filter((c) => c.fuel_bearing).reduce((acc, c) => acc + (amounts.get(c.id)?.minor ?? 0n), 0n);
  return {
    qty: Dec.of(base, exponentOf(ch.currency)),
    rate: Dec.of(r.pct.coef, r.pct.scale + 2).trimmed(), // % → fraction
    fuel: { series: rule.series, index_value: index.value, unit: index.unit, period: index.period, as_of: index.as_of, rule: rule.kind, row: r.row, steps: r.steps, pct: r.pct },
  };
}

/** A zone toll: the destination door's zone in the charge's table, its rate per 100 kg CW. */
function zoneToll(ch: ChargeDef, tariff: Tariff, road: RoadQuantities, env: RoadEnv): { qty: Dec; rate: Dec; toll: NonNullable<RoadLineReceipt["toll"]> } {
  const zr = ch.zone_rates!;
  const door = parseDoorKey(env.destination);
  const found = door ? lookupZone(tariff.zone_tables[zr.table]!, door) : null;
  if (!found || found.kind === "none") throw new Unpriceable("tariff_config_error", `toll zone table '${zr.table}' of charge '${ch.id}' has ${found ? found.detail : `no door ${env.destination}`}`);
  const qty = Dec.of(road.chargeable_kg.coef, road.chargeable_kg.scale + 2).trimmed(); // per 100 kg, pro rata
  return { qty, rate: zr.rates[found.zone.id]!, toll: { zone_table: zr.table, zone: found.zone.id } };
}

/** Evaluate every charge of an offer (before margin). */
function evaluateOffer(offer: Offer, q: Quantities, env: RoadEnv): RawLine[] {
  const out: RawLine[] = [];
  for (const ml of offer.lines) {
    const amounts = new Map<string, Money>();
    for (const ch of ml.line.charges) {
      if (SHIPMENT_LEVEL.has(ch.basis)) continue;
      if (ch.breaks.length > 0) {
        // Weight-break freight: the break, its rated weight and M come from air-breaks.ts (no max: load).
        const f = airFreight(ch, airOf(q).chargeable_kg, ml.line.higher_break_rule ?? true);
        amounts.set(ch.id, f.amount);
        const weight_break = { break_min_kg: f.choice.break_min_kg, rated_kg: f.choice.rated_kg, minimum_applied: f.minimum_applied };
        out.push({ ml, ch, equipment: ml.equipment, qty: f.choice.rated_kg, rate: f.choice.rate, amount: f.amount, clamped: f.minimum_applied ? "min" : null, weight_break, ...NO_ROAD_FACTS });
        continue;
      }
      if (ch.bands.length > 0) {
        // Banded groupage freight: band, floor and minimum from road-bands.ts (no max: load).
        if (!q.road) throw new Error("internal: banded freight without road quantities");
        const f = bandFreight(ch, q.road.chargeable_kg);
        amounts.set(ch.id, f.amount);
        const band = { from_kg: f.band.from_kg, to_kg: f.band.to_kg, basis: f.band.basis, floor_applied: f.floor_applied, minimum_applied: f.minimum_applied };
        const clamped = f.floor_applied || f.minimum_applied ? "min" : null;
        out.push({ ml, ch, equipment: ml.equipment, qty: f.qty, rate: f.band.rate, amount: f.amount, clamped, weight_break: null, ...NO_ROAD_FACTS, band });
        continue;
      }
      if (ch.fuel || ch.zone_rates) {
        // Road surcharges: the floater on the fuel-bearing amounts (ordered before it at load), a zone toll.
        let rated: { qty: Dec; rate: Dec; fuel?: RoadLineReceipt["fuel"]; toll?: RoadLineReceipt["toll"] };
        if (ch.fuel) rated = floater(ch, ml.line, amounts, env);
        else if (q.road) rated = zoneToll(ch, offer.tariff, q.road, env);
        else throw new Error("internal: a zone toll without road quantities");
        const c = clamp(chargeAmount(rated.rate, rated.qty, ch.currency), ch);
        amounts.set(ch.id, c.amount);
        out.push({ ml, ch, equipment: ml.equipment, qty: rated.qty, rate: rated.rate, amount: c.amount, clamped: c.clamped, weight_break: null, ...NO_ROAD_FACTS, fuel: rated.fuel ?? null, toll: rated.toll ?? null });
        continue;
      }
      let qty: Dec;
      let exact: Money;
      if (ch.basis === "PCT_OF") {
        const base = ch.percent_of.reduce((acc, id) => acc + (amounts.get(id)?.minor ?? 0n), 0n);
        qty = Dec.of(base, exponentOf(ch.currency));
        exact = chargeAmount(ch.rate, qty, ch.currency);
      } else {
        qty = qtyFor(ch.basis, ml.equipment, q);
        exact = chargeAmount(ch.rate, qty, ch.currency);
      }
      const c = clamp(exact, ch);
      amounts.set(ch.id, c.amount);
      out.push({ ml, ch, equipment: ml.equipment, qty, rate: ch.rate, amount: c.amount, clamped: c.clamped, weight_break: null, ...NO_ROAD_FACTS });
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
    const c = clamp(chargeAmount(ch.rate, Dec.ONE, ch.currency), ch);
    out.push({ ml: first, ch, equipment: null, qty: Dec.ONE, rate: ch.rate, amount: c.amount, clamped: c.clamped, weight_break: null, ...NO_ROAD_FACTS });
  }
  return out;
}

function receiptFor(t: Tariff, rl: RawLine | null, chargeId: string, marginRuleId: string | null, q?: Quantities) {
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
    ...(rl && (q?.road || rl.band || rl.fuel || rl.toll) ? { road: { cw: q?.road ?? null, band: rl.band, fuel: rl.fuel, toll: rl.toll } } : {}),
  };
}

/** Whether an LTL shipment is above its rate line's groupage limits (chargeable weight or loading metres). */
function limitExcess(road: RoadQuantities, limits: GroupageLimits): boolean {
  const ldmOver = limits.max_ldm !== null && road.ldm !== null && road.ldm.cmp(limits.max_ldm) > 0;
  return road.chargeable_kg.cmp(limits.max_cw_kg) > 0 || ldmOver;
}

const limitText = (l: GroupageLimits): string => `${l.max_cw_kg} kg${l.max_ldm ? ` / ${l.max_ldm} ldm` : ""}`;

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
export function price(input: PriceInput, tariffs: readonly Tariff[], ctx: PricingContext, onInternalError?: (err: unknown) => void): PricingResult {
  try {
    return priceOrThrow(input, tariffs, ctx);
  } catch (err) {
    let detail: string;
    if (isDataError(err)) detail = `pricing failed on the tenant's data: ${err.message.slice(0, 200)}`;
    else {
      detail = `internal pricing error (${err instanceof Error ? err.name : typeof err})`;
      onInternalError?.(err);
    }
    const trace: PricingTrace = { as_of: ctx.as_of, pricing_date: ctx.as_of, considered: 0, excluded: [], margin_rule_ids: [], fx_age_days: null };
    return { kind: "unpriceable", reason: "tariff_config_error", detail, trace };
  }
}

function priceOrThrow(input: PriceInput, tariffs: readonly Tariff[], ctx: PricingContext): PricingResult {
  const pricing_date = maxDate(ctx.as_of, input.ready_date ?? ctx.as_of);
  const trace: PricingTrace = {
    as_of: ctx.as_of,
    pricing_date,
    considered: 0,
    excluded: [],
    margin_rule_ids: [],
    fx_age_days: null,
  };
  const fail = (reason: UnpriceableReason, detail: string): PricingResult => ({ kind: "unpriceable", reason, detail, trace });
  // Context validation: an option count below one is a tenant configuration error, never clamped
  // silently (the guard would then disagree with what is presented — close-out A7).
  if (!Number.isInteger(ctx.max_options) || ctx.max_options < 1) return fail("tariff_config_error", `max_options must be a whole number ≥ 1 (got ${ctx.max_options})`);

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
    as_of: ctx.as_of,
    pricing_date,
  });
  trace.considered = match.trace.considered;
  trace.excluded = [...match.trace.excluded];
  const road = ROAD_MODES.has(input.mode);
  if (match.kind === "none") {
    const detail = road && match.reason === "out_of_scope_lane" ? roadNoRateDetail(input, tariffs) : `no usable rate for ${input.origin}→${input.destination}`;
    return fail(match.reason, detail);
  }
  if (match.kind === "ambiguous") return fail("ambiguous_request", match.groups.map((g) => `${g.key}: ${g.line_ids.join("|")}`).join("; "));
  if (match.kind === "capacity") return fail("pricing_capacity_exceeded", "too many candidate offers");

  // FX is validated lazily: only when some option actually needs a conversion.
  let fxChecked = false;
  const fxOrFail = (): FxSnapshot => {
    if (!ctx.fx) throw new Unpriceable("fx_missing_rate", "a currency conversion is needed but no FX snapshot is configured");
    if (!fxChecked) {
      const errors = validateFx(ctx.fx);
      if (errors.length > 0) throw new Unpriceable("fx_invalid", errors.join("; "));
      const fresh = fxFreshness(ctx.fx, ctx.as_of);
      if (fresh !== "ok") throw new Unpriceable("fx_invalid", `FX snapshot of ${ctx.fx.as_of} is ${fresh} relative to ${ctx.as_of}`);
      trace.fx_age_days = dayNumber(ctx.as_of) - dayNumber(ctx.fx.as_of);
      fxChecked = true;
    }
    return ctx.fx;
  };
  const convertSubtotal = (minor: bigint, from: Currency, kind: "BUY" | "SELL", receipts: FxReceipt[]): bigint => {
    if (from === ctx.quote_currency) return minor;
    try {
      const r = convert(money(minor, from), ctx.quote_currency, fxOrFail(), kind);
      if (r.receipt) receipts.push(r.receipt);
      return r.money.minor;
    } catch (e) {
      // Only a genuinely absent rate is fx_missing_rate; bound overflows surface as AmountBoundError.
      if (e instanceof FxMissingRateError) throw new Unpriceable("fx_missing_rate", e.message);
      throw e;
    }
  };
  const sumConverted = (lines: readonly ChargeLine[], pick: (l: ChargeLine) => Money | null, kind: "BUY" | "SELL", receipts: FxReceipt[]) =>
    [...subtotals(lines, pick)].reduce((acc, [ccy, minor]) => acc + convertSubtotal(minor, ccy, kind, receipts), 0n);

  const candidates: RouteOption[] = [];
  const marginRuleIds = new Set<string>();
  /** Road: offers whose CW hangs on unknown stackability, and the groupage shipments over a limit. */
  const stackability: { stacked: Dec; notStacked: Dec }[] = [];
  const overLimit: { road: RoadQuantities; limits: GroupageLimits }[] = [];
  /** An LTL line's quantities: the base plus its own chargeable weight — or why the offer cannot price. */
  const roadQuantities = (line: RateLine): Quantities | "stackability_decisive" | "groupage_limit" => {
    const cw = roadChargeableWeight(input.cargo, line.road_cw!);
    if (cw.kind === "stackability_decisive") {
      stackability.push({ stacked: cw.if_stackable_kg, notStacked: cw.if_not_stackable_kg });
      return "stackability_decisive";
    }
    if (limitExcess(cw.road, line.groupage_limits!)) {
      overLimit.push({ road: cw.road, limits: line.groupage_limits! });
      return "groupage_limit";
    }
    return { ...quantities, road: cw.road };
  };
  try {
    for (const offer of match.offers) {
      try {
      // The volume divisor is rate-line data (AIR): an air offer's quantities use its own line's; so is an
      // LTL line's chargeable-weight rule.
      const line0 = offer.lines[0]!.line;
      const divisor = line0.volume_divisor;
      const rq = line0.road_cw ? roadQuantities(line0) : null;
      if (typeof rq === "string") {
        trace.excluded.push({ key: offer.key, reason: rq });
        continue;
      }
      const q = rq ?? (divisor ? mod.quantities(input.cargo, { volume_divisor: divisor }) : quantities);
      let raw: RawLine[];
      try {
        raw = evaluateOffer(offer, q, { as_of: ctx.as_of, fuel_indices: ctx.fuel_indices ?? [], destination: input.destination });
      } catch (e) {
        if (e instanceof OfferRejected) {
          trace.excluded.push({ key: offer.key, reason: e.message });
          continue;
        }
        throw e;
      }
      const priceKind = offer.lines[0]!.line.price_kind;
      let rule: MarginRule | null = null;
      if (priceKind === "BUY") {
        const sel = selectMarginRule(ctx.margin_rules, {
          mode: input.mode,
          origin: input.origin,
          destination: input.destination,
          groups: ctx.port_groups,
        });
        if (sel.kind === "none") {
          trace.excluded.push({ key: offer.key, reason: "no_margin_rule" });
          continue;
        }
        if (sel.kind !== "rule") {
          trace.excluded.push({ key: offer.key, reason: sel.kind === "ambiguous" ? `ambiguous_margin_rule:${sel.rule_ids.join("|")}` : "invalid_margin_rule" });
          continue;
        }
        rule = sel.rule;
        marginRuleIds.add(rule.id);
        trace.margin_rule_ids = [...marginRuleIds].sort(cmpStr);
      }

      const lines: ChargeLine[] = raw.map((r) => {
        const applied = rule !== null && rule.kind !== "FLAT" && appliesTo(rule, r.ch.category);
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
          sell: rule ? lineSell(r.amount, r.ch.category, rule) : r.amount,
          clamped: r.clamped,
          receipt: receiptFor(offer.tariff, r, r.ch.id, applied ? rule!.id : null, q),
        };
      });

      const adjustments: ChargeLine[] = [];
      const marginLine = (code: "MARGIN_FLAT" | "MARGIN_ADJ", description: string, sell: Money): ChargeLine => ({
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
      });
      if (rule && rule.kind === "FLAT" && rule.currency) {
        adjustments.push(marginLine("MARGIN_FLAT", "Service fee", fromMajor(rule.value.toString(), rule.currency)));
      }

      const fx_conversions: FxReceipt[] = [];
      const all = () => [...lines, ...adjustments];
      // ONE conversion per currency subtotal (spec §6): a FLAT fee joins its currency's subtotal before
      // it is converted. A FLAT rule cannot carry a minimum margin (validateMarginRule), so whenever one
      // applies below, the subtotals hold the BUY-derived lines only (spec §16.2).
      let quoteMinor = sumConverted(all(), (l) => l.sell, "SELL", fx_conversions);

      if (rule?.min_margin) {
        if (rule.min_margin.currency !== ctx.quote_currency) {
          trace.excluded.push({ key: offer.key, reason: "min_margin_currency_mismatch" });
          continue;
        }
        const buyQuote = sumConverted(lines, (l) => l.buy, "BUY", fx_conversions);
        const shortfall = rule.min_margin.minor - (quoteMinor - buyQuote);
        if (shortfall > 0n) {
          adjustments.push(marginLine("MARGIN_ADJ", "Minimum service charge", money(shortfall, ctx.quote_currency)));
          quoteMinor += shortfall;
        }
      }

      const by_currency = [...subtotals(all(), (l) => l.sell).entries()].map(([ccy, minor]) => money(minor, ccy));
      const ends = offer.lines.flatMap((ml) => [ml.line.valid_to, ml.tariff.valid_to]);
      const valid_until = ends.reduce(minDate, addDays(ctx.as_of, ctx.quote_validity_days));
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
      };
      // The id hashes the whole commercial option (tariff hash, quantities, lines, totals, FX, validity).
      const id = createHash("sha256").update(JSON.stringify(toWire({ tariff_hash: offer.tariff.content_hash, option }))).digest("hex");
      candidates.push({ id, ...option });
      } catch (e) {
        if (e instanceof AmountBoundError) {
          trace.excluded.push({ key: offer.key, reason: "amount_out_of_bound" });
          continue;
        }
        if (e instanceof Unpriceable) trace.excluded.push({ key: offer.key, reason: e.reason });
        throw e;
      }
    }
  } catch (e) {
    if (e instanceof Unpriceable) return fail(e.reason, e.message);
    throw e;
  }

  trace.margin_rule_ids = [...marginRuleIds].sort(cmpStr);
  // Stackability is asked whenever it decides some offer's weight: quoting the others would hide an option.
  if (stackability.length > 0) {
    const s = stackability[0]!;
    const missing_fields: RequestField[] = ["stackable"];
    return { kind: "unpriceable", reason: "missing_required_field", missing_fields, detail: `whether the goods can be stacked changes the chargeable weight (${s.stacked} kg stacked, ${s.notStacked} kg not)`, trace };
  }
  const offerFailures = trace.excluded.filter((x) => match.offers.some((o) => o.key === x.key));
  if (candidates.length === 0 && overLimit.length > 0 && offerFailures.every((x) => x.reason === "groupage_limit")) {
    const r = overLimit[0]!.road;
    const what = `chargeable weight ${r.chargeable_kg} kg${overLimit.some((o) => o.limits.max_ldm !== null) && r.ldm ? `, ${r.ldm} loading metres` : ""}`;
    const limits = [...new Set(overLimit.map((o) => limitText(o.limits)))].join("; ");
    return fail("request_too_large", `the shipment (${what}) is above the groupage limit of every LTL rate (${limits})`);
  }
  if (candidates.length === 0 && offerFailures.length > 0 && offerFailures.every((x) => x.reason === "amount_out_of_bound")) {
    return fail("pricing_capacity_exceeded", "an amount exceeds the supported maximum");
  }
  if (candidates.length === 0) {
    return fail("tariff_config_error", `rates matched but every offer was invalid: ${trace.excluded.map((x) => `${x.key}=${x.reason}`).join(", ")}`);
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
