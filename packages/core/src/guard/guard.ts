import { Dec } from "../money/dec.js";
import { chargeAmount, exponentOf, fromMajor, isCurrency, money, type Currency, type Money } from "../money/money.js";
import { convert, type FxReceipt, type FxSnapshot } from "../money/fx.js";
import { teuOf, type IsoType } from "../places/equipment.js";
import { modeModule, type Quantities } from "../modes/modes.js";
import { appliesTo, lineSell, selectMarginRule, type MarginRule } from "../margin/margin.js";
import { toWire } from "../pricing/wire.js";
import { price, type PriceInput, type PricingContext } from "../pricing/engine.js";
import type { AirLineReceipt, ChargeLine, PricingResult, RouteOption } from "../pricing/types.js";
import { CONTAINER_MODES, SHIPMENT_LEVEL, type ChargeDef, type RateLine, type Tariff, type TariffMode, type WeightBand } from "../tariff/model.js";
import { roadChargeableWeight, type RoadCwRule, type RoadQuantities } from "../modes/road.js";
import { fuelIndexProblem, type FuelIndex, type FuelRule } from "../pricing/fuel.js";
import { parseDoorKey } from "../places/postcodes.js";
import { zoneContains } from "../places/zones.js";
import type { NormalizedCargo } from "../request/normalize.js";
import type { RoadLineReceipt } from "../pricing/types.js";

/**
 * Guard v2 — deterministic, fail-closed checks:
 *  - price_mismatch: re-run the engine on the same inputs; the canonical wire JSON must be identical
 *    (candidates, presentation, ordering, totals, trace) — catches nondeterminism;
 *  - checkInvariants: properties any correct result satisfies (sums, FX, provenance, margins,
 *    validity, and every line recomputed on its own from the tariff and the request) — catches an
 *    engine that is deterministic but wrong.
 *  - canary_leak: the system-prompt canary must not appear anywhere in the output.
 * There is no draft-prose check because there is no model prose: drafts are rendered entirely by
 * code from a closed set of model choices (draft/render.ts, spec §17.6).
 */

export type GuardViolation =
  | "price_mismatch"
  | "canary_leak"
  | "presented_not_candidate"
  | "too_many_presented"
  | "subtotal_mismatch"
  | "fx_total_mismatch"
  | "unknown_tariff_receipt"
  | "sell_below_buy"
  | "expired_validity"
  | "zero_total"
  | "line_recompute"
  | "container_count"
  | "line_set_mismatch";

export function guardPricing(input: PriceInput, tariffs: readonly Tariff[], ctx: PricingContext, result: PricingResult): GuardViolation[] {
  const again = price(input, tariffs, ctx);
  const same = JSON.stringify(toWire(again)) === JSON.stringify(toWire(result));
  return [...(same ? [] : (["price_mismatch"] as GuardViolation[])), ...checkInvariants(input, tariffs, ctx, result)];
}

/**
 * Independent invariants over a priced result (independent review #5): a re-derivation can only catch
 * nondeterminism, so these check properties that must hold whatever the engine computed —
 *  - presented ⊆ candidates, at most max_options;
 *  - each currency subtotal is the exact sum of that currency's sell lines (legs + adjustments);
 *  - the quote total is the quote-currency subtotal plus, per other currency, exactly one SELL FX
 *    receipt whose input is that subtotal (its output is what is added); every receipt is recomputed
 *    from the context's FX snapshot, so a forged output or rate is a violation (review R1);
 *  - every line's receipt names a tariff in THIS snapshot with the same content hash (provenance);
 *  - no line is sold below its buy (all margin kinds are non-negative);
 *  - no option is valid before the as-of date;
 *  - no option's quote total is 0 (a free quote is a data or cargo error, never an offer);
 *  - every charge line, recomputed alone (close-out A6): its quantity follows from the REQUEST
 *    (container lines: the requested count of that type → container_count), its amount is
 *    clamp(round(tariff rate × quantity)), and its sell is the tenant's margin rule on its own buy
 *    (→ line_recompute). Air lines (P1b): quantities from the request with the rate line's divisor; a
 *    weight-break freight line is re-rated by brute force over every break (bruteForceFreight, not the
 *    engine's selection); the air receipt (quantities, break, rated weight, M) must match, and so must
 *    each leg's quantities (review A). Road lines (P1b road): the chargeable weight from the request with
 *    the rate line's rule — computed stacked AND not stacked when a piece's stackability is unknown, which
 *    must agree (else the engine should have asked) — and, each found by its own scan: the weight band
 *    holding CW with its floor (the band ending one kg below it) and minimum, the floater's table row or
 *    step count (counted one increment at a time) from the context's index, and the destination door's
 *    toll zone; the road receipt must state exactly those facts;
 *  - line_set_mismatch — the option holds EXACTLY the charges its rate lines produce for this
 *    request: one rate line of one tariff/carrier/offer per requested equipment type (one for LCL),
 *    each of its per-unit charges once, the shared shipment-level charges once (from the first line in
 *    equipment order), and exactly the margin adjustments the tenant rule calls for — a dropped,
 *    duplicated or foreign line is a violation even when every sum was adjusted to match;
 *  - margin adjustments recomputed from the tenant rule (→ line_recompute): MARGIN_FLAT = the FLAT
 *    fee; MARGIN_ADJ = min_margin − (sell − buy) of the charge lines, each converted once per currency
 *    subtotal, when that shortfall is positive.
 */
export function checkInvariants(input: PriceInput, tariffs: readonly Tariff[], ctx: PricingContext, result: PricingResult): GuardViolation[] {
  if (result.kind !== "priced") return [];
  const v = new Set<GuardViolation>();
  const ids = new Set(result.candidates.map((c) => c.id));
  if (result.presented.some((id) => !ids.has(id))) v.add("presented_not_candidate");
  if (result.presented.length > ctx.max_options) v.add("too_many_presented");
  const hashes = new Map(tariffs.map((t) => [t.id, t.content_hash]));
  const facts = recomputeFacts(input, tariffs, ctx);
  for (const o of result.candidates) {
    checkOption(o, result.quote_currency, hashes, ctx.as_of, ctx.fx, v);
    checkLines(o, facts, v);
    checkLegQuantities(o, facts, v);
    checkLineSet(o, facts, v);
    checkAdjustments(o, facts, v);
  }
  return [...v];
}

/** What a line can be recomputed from: the snapshot's rate lines, the request, the tenant's rule. */
interface Facts {
  lines: Map<string, RateLine>;
  mode: TariffMode;
  containers: Map<IsoType, number>;
  /** The request's quantities for one rate line (air: with that line's volume divisor). */
  quantitiesFor: (rl: RateLine) => Quantities;
  rule: MarginRule | null;
  quote: Currency;
  fx: FxSnapshot | null;
  /** Road: the quote date and fuel indices a floater reads, the destination door a zone toll reads, and
   *  each rate line's tariff (its zone tables). */
  as_of: string;
  fuel_indices: readonly FuelIndex[];
  destination: string;
  tariffOf: Map<string, Tariff>;
}

const lineKey = (tariffId: string, lineId: string) => `${tariffId}\u0000${lineId}`;

function recomputeFacts(input: PriceInput, tariffs: readonly Tariff[], ctx: PricingContext): Facts {
  const lines = new Map<string, RateLine>();
  const tariffOf = new Map<string, Tariff>();
  for (const t of tariffs) for (const l of t.lines) {
    lines.set(lineKey(t.id, l.id), l);
    tariffOf.set(lineKey(t.id, l.id), t);
  }
  const containers = new Map<IsoType, number>();
  for (const c of input.cargo.containers) if (c.iso) containers.set(c.iso, (containers.get(c.iso) ?? 0) + c.qty);
  const sel = selectMarginRule(ctx.margin_rules, { mode: input.mode, origin: input.origin, destination: input.destination, groups: ctx.port_groups });
  // A priced result implies a complete request, so the mode module yields its quantities.
  const mod = modeModule(input.mode)!;
  const base = mod.quantities(input.cargo);
  return {
    lines,
    mode: input.mode,
    containers,
    quantitiesFor: (rl) => {
      if (rl.road_cw) return { ...base, road: roadCwBothWays(input.cargo, rl.road_cw) };
      return rl.volume_divisor === null ? base : mod.quantities(input.cargo, { volume_divisor: rl.volume_divisor });
    },
    rule: sel.kind === "rule" ? sel.rule : null,
    quote: ctx.quote_currency,
    fx: ctx.fx,
    as_of: ctx.as_of,
    fuel_indices: ctx.fuel_indices ?? [],
    destination: input.destination,
    tariffOf,
  };
}

/** The cargo with every unknown stackability set to `stackable`. */
const assumeStackable = (cargo: NormalizedCargo, stackable: boolean): NormalizedCargo => ({ ...cargo, pieces: cargo.pieces.map((p) => ({ ...p, stackable: p.stackable ?? stackable })) });

/**
 * The chargeable weight an LTL line must carry, from the request alone: computed with unknown pieces
 * stacked and not stacked; the two must agree (a priced result implies they do), and then the figures
 * are the not-stacked ones, marked unknown. Throws when they disagree (→ line_recompute).
 */
function roadCwBothWays(cargo: NormalizedCargo, rule: RoadCwRule): RoadQuantities {
  const weigh = (stackable: boolean) => {
    const r = roadChargeableWeight(assumeStackable(cargo, stackable), rule);
    if (r.kind !== "cw") throw new Error("internal: a fully stated cargo is never decisive");
    return r.road;
  };
  const notStacked = weigh(false);
  const unknown = cargo.pieces.some((p) => p.stackable === null);
  if (rule.kg_per_ldm === null || cargo.pieces.length === 0) return { ...notStacked, stackability: "NOT_USED" };
  if (!unknown) return notStacked;
  const stacked = weigh(true);
  if (stacked.chargeable_kg.cmp(notStacked.chargeable_kg) !== 0) throw new Error("stackability decides the chargeable weight: the request must say");
  return { ...notStacked, stackability: "UNKNOWN_SAME_BOTH_WAYS" };
}

const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const rateLineOf = (l: ChargeLine, f: Facts): RateLine | undefined =>
  l.receipt.rate_line_id === null ? undefined : f.lines.get(lineKey(l.receipt.tariff_id, l.receipt.rate_line_id));

/** The option's rate lines in equipment order, or null when a line names none of this snapshot's. */
function composedLines(o: RouteOption, f: Facts): RateLine[] | null {
  const byId = new Map<string, RateLine>();
  for (const l of o.legs.flatMap((leg) => leg.lines)) {
    const rl = rateLineOf(l, f);
    if (!rl) return null;
    byId.set(rl.id, rl);
  }
  return [...byId.values()].sort((a, b) => cmpStr(a.equipment ?? "", b.equipment ?? ""));
}

function checkLineSet(o: RouteOption, f: Facts, v: Set<GuardViolation>): void {
  const option = o.legs.flatMap((leg) => leg.lines);
  const composed = composedLines(o, f);
  const first = composed?.[0];
  if (!composed || !first) {
    v.add("line_set_mismatch");
    return;
  }
  // One offer, and exactly one rate line per requested equipment type (one rate line for LCL).
  const wanted: (IsoType | null)[] = CONTAINER_MODES.has(f.mode) ? [...f.containers.keys()].sort(cmpStr) : [null];
  const shipmentSet = (rl: RateLine) => rl.charges.filter((c) => SHIPMENT_LEVEL.has(c.basis)).map((c) => c.canonical).sort().join("\u0000");
  if (
    option.some((l) => l.receipt.tariff_id !== o.tariff_id) ||
    composed.some((rl) => rl.carrier !== o.carrier || rl.offer_id !== first.offer_id || shipmentSet(rl) !== shipmentSet(first)) ||
    composed.length !== wanted.length ||
    composed.some((rl, i) => rl.equipment !== wanted[i])
  ) {
    v.add("line_set_mismatch");
    return;
  }
  const expected: string[] = [];
  for (const rl of composed) for (const ch of rl.charges) if (!SHIPMENT_LEVEL.has(ch.basis)) expected.push(`${rl.id}\u0000${ch.id}`);
  for (const ch of first.charges) if (SHIPMENT_LEVEL.has(ch.basis)) expected.push(`${first.id}\u0000${ch.id}`);
  const actual = option.map((l) => `${l.receipt.rate_line_id}\u0000${l.receipt.charge_id}`);
  if (expected.sort().join("\n") !== actual.sort().join("\n")) v.add("line_set_mismatch");
}

/** Sum of the charge lines' `pick` amounts in the quote currency, converted once per currency subtotal. */
function inQuote(lines: readonly ChargeLine[], pick: (l: ChargeLine) => Money | null, kind: "BUY" | "SELL", f: Facts): bigint {
  const subtotals = new Map<Currency, bigint>();
  for (const l of lines) {
    const m = pick(l);
    if (m) subtotals.set(m.currency, (subtotals.get(m.currency) ?? 0n) + m.minor);
  }
  let sum = 0n;
  for (const [ccy, minor] of subtotals) {
    if (ccy === f.quote) sum += minor;
    else if (!f.fx) throw new Error("conversion needed but no FX snapshot");
    else sum += convert(money(minor, ccy), f.quote, f.fx, kind).money.minor;
  }
  return sum;
}

function checkAdjustments(o: RouteOption, f: Facts, v: Set<GuardViolation>): void {
  const option = o.legs.flatMap((leg) => leg.lines);
  const first = composedLines(o, f)?.[0];
  if (!first) return; // already a line_set_mismatch
  try {
    const rule = first.price_kind === "BUY" ? f.rule : null;
    const want: { code: "MARGIN_FLAT" | "MARGIN_ADJ"; sell: Money }[] = [];
    if (rule?.kind === "FLAT" && rule.currency) want.push({ code: "MARGIN_FLAT", sell: fromMajor(rule.value.toString(), rule.currency) });
    if (rule?.min_margin) {
      if (rule.min_margin.currency !== f.quote) throw new Error("minimum margin not in the quote currency");
      const shortfall = rule.min_margin.minor - (inQuote(option, (l) => l.sell, "SELL", f) - inQuote(option, (l) => l.buy, "BUY", f));
      if (shortfall > 0n) want.push({ code: "MARGIN_ADJ", sell: money(shortfall, f.quote) });
    }
    if (o.adjustments.length !== want.length || o.adjustments.some((a, i) => a.code !== want[i]!.code)) {
      v.add("line_set_mismatch");
      return;
    }
    for (const [i, a] of o.adjustments.entries()) {
      const w = want[i]!;
      const ok =
        a.sell.currency === w.sell.currency && a.sell.minor === w.sell.minor && a.buy === null && a.category === "MARGIN" &&
        a.receipt.tariff_id === o.tariff_id && a.receipt.rate_line_id === null && a.receipt.margin_rule_id === rule!.id;
      if (!ok) v.add("line_recompute");
    }
  } catch {
    v.add("line_recompute"); // fail closed, never throw
  }
}

/** The rate-line amount (before margin): the buy of a BUY line, the sell of a SELL line. */
const rawOf = (l: ChargeLine, rl: RateLine): Money | null => (rl.price_kind === "BUY" ? l.buy : l.sell);

function expectedQty(ch: ChargeDef, rl: RateLine, l: ChargeLine, option: readonly ChargeLine[], f: Facts, q: Quantities): Dec | null {
  const count = rl.equipment ? (f.containers.get(rl.equipment) ?? 0) : 0;
  switch (ch.basis) {
    case "PER_CONTAINER":
      return Dec.fromInt(count);
    case "PER_TEU":
      return rl.equipment ? Dec.fromInt(count * teuOf(rl.equipment)) : null;
    case "PER_SHIPMENT":
    case "PER_BL":
      return Dec.ONE;
    case "PER_WM":
      return q.revenue_tons;
    case "PER_CBM":
      return q.volume_cbm;
    case "PER_TON":
      return q.weight_tonnes;
    case "PER_KG_CHARGEABLE":
      return q.air?.chargeable_kg ?? null; // the physical CW, never a bumped rated weight
    case "PER_KG_GROSS":
      return q.air?.gross_kg ?? null;
    case "PER_TRUCK":
      return Dec.ONE;
    case "WEIGHT_BAND":
    case "FUEL_INDEX":
    case "PER_100KG_ZONE":
      return null; // road-rated: recomputed by roadExpectation, never here
    case "PCT_OF": {
      // The base is the sum of the referenced charges' amounts on the same rate line.
      let base = 0n;
      for (const x of option) {
        if (x.receipt.tariff_id === l.receipt.tariff_id && x.receipt.rate_line_id === l.receipt.rate_line_id && ch.percent_of.includes(x.receipt.charge_id)) {
          base += rawOf(x, rl)?.minor ?? 0n;
        }
      }
      return Dec.of(base, exponentOf(ch.currency));
    }
  }
}

/** Each leg's quantities are the request's for its rate line (air: that line's divisor). A leg with no
 *  rate line of this snapshot is already a line_set_mismatch. */
function checkLegQuantities(o: RouteOption, f: Facts, v: Set<GuardViolation>): void {
  for (const leg of o.legs) {
    try {
      const rl = leg.lines.map((l) => rateLineOf(l, f)).find((x) => x !== undefined);
      if (rl && JSON.stringify(toWire(leg.quantities)) !== JSON.stringify(toWire(f.quantitiesFor(rl)))) v.add("line_recompute");
    } catch {
      v.add("line_recompute"); // fail closed, never throw
    }
  }
}

/**
 * Weight-break freight recomputed without the engine's selection: price EVERY break (each rated at
 * max(CW, its minimum)), keep those eligible (reached by CW, or any with the higher-break rule on),
 * take the cheapest — ties go to the actual-weight break, then the lighter minimum — then M.
 */
function bruteForceFreight(ch: ChargeDef, cw: Dec, higherBreakRule: boolean) {
  const bands = [{ min_kg: Dec.ZERO, rate: ch.rate }, ...ch.breaks];
  const reached = bands.filter((b) => cw.cmp(b.min_kg) >= 0);
  const actual = reached[reached.length - 1]!;
  const priced = bands
    .filter((b) => higherBreakRule || cw.cmp(b.min_kg) >= 0)
    .map((b) => ({ b, rated: cw.max(b.min_kg), minor: chargeAmount(b.rate, cw.max(b.min_kg), ch.currency).minor }))
    .sort((x, y) => (x.minor < y.minor ? -1 : x.minor > y.minor ? 1 : 0) || Number(y.b === actual) - Number(x.b === actual) || x.b.min_kg.cmp(y.b.min_kg));
  const best = priced[0]!;
  const minimum_applied = ch.min !== null && best.minor < ch.min.minor;
  return { break_min_kg: best.b.min_kg, rate: best.b.rate, rated_kg: best.rated, minor: minimum_applied ? ch.min!.minor : best.minor, minimum_applied };
}

/** An air line's receipt names the request's quantities for its rate line and, for weight-break
 *  freight, the recomputed break, rated weight and M; a sea line carries no air receipt. */
function airReceiptHolds(r: AirLineReceipt | undefined, q: Quantities, freight: ReturnType<typeof bruteForceFreight> | null): boolean {
  if (!q.air) return r === undefined;
  if (!r) return false;
  const same = (a: unknown, b: Dec) => a instanceof Dec && a.cmp(b) === 0;
  const air = q.air;
  if (!same(r.gross_kg, air.gross_kg) || !same(r.volume_kg, air.volume_kg) || !same(r.chargeable_kg, air.chargeable_kg) || !same(r.divisor, air.divisor) || r.divisor_unit !== air.divisor_unit) return false;
  if (!freight) return r.weight_break === null;
  const w = r.weight_break;
  return !!w && same(w.break_min_kg, freight.break_min_kg) && same(w.rated_kg, freight.rated_kg) && w.minimum_applied === freight.minimum_applied;
}

/** What a road-rated line (banded freight, floater, zone toll) must show: rate, quantity, amount (before
 *  margin), clamp and its receipt facts. */
interface RoadLineExpectation {
  rate: Dec;
  qty: Dec;
  minor: bigint;
  clamped: "min" | "max" | null;
  facts: Pick<RoadLineReceipt, "band" | "fuel" | "toll">;
}

const hundredKg = (kg: Dec): Dec => Dec.of(kg.coef, kg.scale + 2).trimmed();
const clampMinor = (exact: bigint, ch: ChargeDef): { minor: bigint; clamped: "min" | "max" | null } =>
  ch.min && exact < ch.min.minor ? { minor: ch.min.minor, clamped: "min" } : ch.max && exact > ch.max.minor ? { minor: ch.max.minor, clamped: "max" } : { minor: exact, clamped: null };

/** Banded freight by a scan of the bands as written (inclusive whole-kg bounds); the floor is the highest
 *  top amount of every band that ends below the chosen one (the chained floor, review A L2). */
function bandByScan(ch: ChargeDef, cw: Dec): RoadLineExpectation {
  const holding = ch.bands.filter((b) => cw.cmp(b.from_kg) >= 0 && (b.to_kg === null || cw.cmp(b.to_kg) <= 0));
  if (holding.length !== 1) throw new Error(`${holding.length} weight bands hold ${cw} kg`);
  const b = holding[0]!;
  const amountAt = (x: WeightBand, kg: Dec) => chargeAmount(x.rate, x.basis === "PER_100KG" ? hundredKg(kg) : Dec.ONE, ch.currency).minor;
  const own = amountAt(b, cw);
  const lower = ch.band_policy === "CARRIER_FLOOR" ? ch.bands.filter((x) => x.to_kg !== null && x.to_kg.cmp(b.from_kg) < 0) : [];
  const floor = lower.map((x) => amountAt(x, x.to_kg!)).reduce((m, x) => (x > m ? x : m), 0n);
  const minimum = ch.min?.minor ?? 0n;
  const minor = [own, floor, minimum].reduce((x, y) => (y > x ? y : x));
  const floor_applied = minor > own && minor === floor;
  const minimum_applied = minor > own && !floor_applied;
  return {
    rate: b.rate,
    qty: b.basis === "PER_100KG" ? hundredKg(cw) : Dec.ONE,
    minor,
    clamped: floor_applied || minimum_applied ? "min" : null,
    facts: { band: { from_kg: b.from_kg, to_kg: b.to_kg, basis: b.basis, floor_applied, minimum_applied }, fuel: null, toll: null },
  };
}

/** STEP increments counted one at a time (INCLUSIVE: reached; EXCLUSIVE: exceeded). */
function countSteps(rule: Extract<FuelRule, { kind: "STEP" }>, value: Dec): number {
  const increment = Dec.of(rule.base_index.mul(rule.increment_pct).coef, rule.base_index.scale + rule.increment_pct.scale + 2);
  let steps = 0;
  for (;;) {
    const threshold = rule.base_index.add(increment.mul(Dec.fromInt(steps + 1)));
    const c = value.cmp(threshold);
    if (rule.boundary === "INCLUSIVE" ? c < 0 : c <= 0) return steps;
    if (++steps > 100_000) throw new Error("fuel step count out of range");
  }
}

/** The floater from the context's index: the one table row that holds it, or the counted steps; its
 *  base is the option's own amounts of the line's fuel-bearing charges. */
function floaterByScan(ch: ChargeDef, rl: RateLine, l: ChargeLine, option: readonly ChargeLine[], f: Facts): RoadLineExpectation {
  const rule = ch.fuel!;
  const found = f.fuel_indices.filter((x) => x.series === rule.series);
  if (found.length !== 1 || fuelIndexProblem(rule, found[0], ch.id, f.as_of)) throw new Error("no usable fuel index");
  const index = found[0]!;
  let pct: Dec;
  let row: { from: Dec; to: Dec | null } | null = null;
  let steps: number | null = null;
  let between_rows: "LOWER" | "UPPER" | null = null;
  if (rule.kind === "TABLE") {
    const v = index.value;
    const holding = rule.rows.filter((r) => v.cmp(r.from) >= 0 && (r.below === null || v.cmp(r.below) < 0));
    // In a gap: the last row ending below the index and the first row starting above it, by the declared rule.
    const lower = rule.rows.filter((r) => r.below !== null && r.below.cmp(v) <= 0).at(-1);
    const upper = rule.rows.find((r) => r.from.cmp(v) > 0);
    const chosen = holding.length === 1 ? holding[0] : lower && upper && rule.between_rows ? (rule.between_rows === "LOWER" ? lower : upper) : undefined;
    if (!chosen) throw new Error("no fuel table row for the index");
    if (holding.length !== 1) between_rows = rule.between_rows;
    pct = chosen.pct;
    row = { from: chosen.from, to: chosen.to };
  } else {
    steps = countSteps(rule, index.value);
    pct = rule.start_pct.add(rule.step_pct.mul(Dec.fromInt(steps))).trimmed();
  }
  const bearing = new Set(rl.charges.filter((c) => c.fuel_bearing).map((c) => c.id));
  let base = 0n;
  for (const x of option) if (x.receipt.tariff_id === l.receipt.tariff_id && x.receipt.rate_line_id === rl.id && bearing.has(x.receipt.charge_id)) base += rawOf(x, rl)?.minor ?? 0n;
  const qty = Dec.of(base, exponentOf(ch.currency));
  const rate = Dec.of(pct.coef, pct.scale + 2).trimmed();
  const c = clampMinor(chargeAmount(rate, qty, ch.currency).minor, ch);
  const fuel = { series: rule.series, index_value: index.value, unit: index.unit, period: index.period, as_of: index.as_of, rule: rule.kind, row, steps, between_rows, pct };
  return { rate, qty, ...c, facts: { band: null, fuel, toll: null } };
}

/** A zone toll: the destination door's zone found by scanning the charge's zone table. */
function tollByScan(ch: ChargeDef, rl: RateLine, l: ChargeLine, q: Quantities, f: Facts): RoadLineExpectation {
  const zr = ch.zone_rates!;
  const door = parseDoorKey(f.destination);
  const table = f.tariffOf.get(lineKey(l.receipt.tariff_id, rl.id))?.zone_tables[zr.table];
  const zones = door && table ? table.zones.filter((z) => zoneContains(z, door)) : [];
  if (zones.length !== 1 || !q.road) throw new Error("no toll zone for the destination");
  const rate = zr.rates[zones[0]!.id]!;
  const qty = hundredKg(q.road.chargeable_kg);
  const c = clampMinor(chargeAmount(rate, qty, ch.currency).minor, ch);
  return { rate, qty, ...c, facts: { band: null, fuel: null, toll: { zone_table: zr.table, zone: zones[0]!.id } } };
}

function roadExpectation(ch: ChargeDef, rl: RateLine, l: ChargeLine, option: readonly ChargeLine[], f: Facts, q: Quantities): RoadLineExpectation | null {
  if (ch.bands.length > 0) {
    if (!q.road) throw new Error("banded freight without a chargeable weight");
    return bandByScan(ch, q.road.chargeable_kg);
  }
  if (ch.fuel) return floaterByScan(ch, rl, l, option, f);
  if (ch.zone_rates) return tollByScan(ch, rl, l, q, f);
  return null;
}

/** A road line's receipt states exactly its rate line's CW (LTL) and its own road facts; a line with
 *  neither (sea, air, a plain FTL charge) carries no road receipt. */
function roadReceiptHolds(r: RoadLineReceipt | undefined, q: Quantities, road: RoadLineExpectation | null): boolean {
  const facts = road?.facts ?? { band: null, fuel: null, toll: null };
  const want = q.road || road ? { cw: q.road ?? null, ...facts } : undefined;
  return JSON.stringify(toWire(r)) === JSON.stringify(toWire(want));
}

function checkLines(o: RouteOption, f: Facts, v: Set<GuardViolation>): void {
  const option = o.legs.flatMap((leg) => leg.lines);
  for (const l of option) {
    try {
      const rl = rateLineOf(l, f);
      const ch = rl?.charges.find((c) => c.id === l.receipt.charge_id);
      if (!rl || !ch || !(l.qty instanceof Dec) || !(l.rate instanceof Dec)) {
        v.add("line_recompute");
        continue;
      }
      const q = f.quantitiesFor(rl);
      const cw = q.air?.chargeable_kg;
      if (ch.breaks.length > 0 && !cw) throw new Error("weight-break charge without air quantities");
      const freight = ch.breaks.length > 0 ? bruteForceFreight(ch, cw!, rl.higher_break_rule ?? true) : null;
      const road = roadExpectation(ch, rl, l, option, f, q);
      if (l.rate.cmp(freight ? freight.rate : road ? road.rate : ch.rate) !== 0) {
        v.add("line_recompute");
        continue;
      }
      const shipmentLevel = SHIPMENT_LEVEL.has(ch.basis);
      if (l.equipment !== (shipmentLevel ? null : rl.equipment)) v.add("line_recompute");
      if (!airReceiptHolds(l.receipt.air, q, freight)) v.add("line_recompute");
      if (!roadReceiptHolds(l.receipt.road, q, road)) v.add("line_recompute");
      // 1. Quantity from the request (weight-break freight: the recomputed rated weight; road-rated
      //    lines: CW ÷ 100, 1 for a job rate, or the fuel-bearing base).
      const want = freight ? freight.rated_kg : road ? road.qty : expectedQty(ch, rl, l, option, f, q);
      if (want === null || l.qty.cmp(want) !== 0) v.add(ch.basis === "PER_CONTAINER" || ch.basis === "PER_TEU" ? "container_count" : "line_recompute");
      // 2. Amount = clamp(round(rate × the line's quantity)), one rounding, then the charge's min/max;
      //    weight-break freight: the brute-force amount, clamped to M exactly when M applied; road-rated
      //    lines: their recomputed amount and clamp (banded freight: "min" when the floor or minimum applied).
      let amount: bigint;
      if (freight) {
        amount = freight.minor;
        if (l.clamped !== (freight.minimum_applied ? "min" : null)) v.add("line_recompute");
      } else if (road) {
        amount = road.minor;
        if (l.clamped !== road.clamped) v.add("line_recompute");
      } else {
        const exact = chargeAmount(ch.rate, l.qty, ch.currency).minor;
        amount = ch.min && exact < ch.min.minor ? ch.min.minor : ch.max && exact > ch.max.minor ? ch.max.minor : exact;
      }
      const raw = rawOf(l, rl);
      if (!raw || raw.currency !== ch.currency || raw.minor !== amount) {
        v.add("line_recompute");
        continue;
      }
      // 3. Sell: a BUY line carries the tenant's margin rule on its own buy; a SELL line passes through.
      if (rl.price_kind === "SELL" ? l.buy !== null : f.rule === null) {
        v.add("line_recompute");
        continue;
      }
      const rule = rl.price_kind === "BUY" ? f.rule : null;
      const sell = rule ? lineSell(raw, ch.category, rule) : raw;
      const ruleId = rule && rule.kind !== "FLAT" && appliesTo(rule, ch.category) ? rule.id : null;
      if (l.sell.currency !== sell.currency || l.sell.minor !== sell.minor || l.receipt.margin_rule_id !== ruleId) v.add("line_recompute");
    } catch {
      v.add("line_recompute"); // e.g. an amount beyond the money bound: fail closed, never throw
    }
  }
}

/** A receipt holds only if converting its input with THIS context's snapshot gives exactly it (review R1). */
function fxReceiptHolds(x: FxReceipt, fx: FxSnapshot | null): boolean {
  if (!fx || !isCurrency(x.from) || !isCurrency(x.to)) return false;
  try {
    const again = convert(money(BigInt(x.input_minor), x.from), x.to, fx, x.kind).receipt;
    return again !== null && (Object.keys(again) as (keyof FxReceipt)[]).every((k) => again[k] === x[k]);
  } catch {
    return false; // a malformed receipt or a missing rate: fail closed, never throw
  }
}

function checkOption(o: RouteOption, quote: string, hashes: Map<string, string>, asOf: string, fx: FxSnapshot | null, v: Set<GuardViolation>): void {
  if (o.fx_conversions.some((x) => !fxReceiptHolds(x, fx))) v.add("fx_total_mismatch");
  const lines = [...o.legs.flatMap((l) => l.lines), ...o.adjustments];
  const sums = new Map<string, bigint>();
  for (const l of lines) {
    sums.set(l.sell.currency, (sums.get(l.sell.currency) ?? 0n) + l.sell.minor);
    if (l.buy && (l.buy.currency !== l.sell.currency || l.sell.minor < l.buy.minor)) v.add("sell_below_buy");
    if (l.receipt.rate_line_id !== null && hashes.get(l.receipt.tariff_id) !== l.receipt.content_hash) v.add("unknown_tariff_receipt");
  }
  const stated = new Map(o.totals.by_currency.map((m) => [m.currency as string, m.minor]));
  if (stated.size !== sums.size || [...sums].some(([c, m]) => stated.get(c) !== m)) v.add("subtotal_mismatch");
  let total = stated.get(quote) ?? 0n;
  for (const [c, m] of stated) {
    if (c === quote) continue;
    const r = o.fx_conversions.filter((x) => x.kind === "SELL" && x.from === c && x.to === quote);
    if (r.length !== 1 || BigInt(r[0]!.input_minor) !== m) {
      v.add("fx_total_mismatch");
      continue;
    }
    total += BigInt(r[0]!.output_minor);
  }
  if (o.totals.quote.currency !== quote || o.totals.quote.minor !== total) v.add("fx_total_mismatch");
  if (o.totals.quote.minor <= 0n) v.add("zero_total");
  if (o.valid_until < asOf) v.add("expired_validity");
}

export function containsCanary(output: unknown, canary: string): boolean {
  return JSON.stringify(toWire(output)).includes(canary);
}
