import { Dec } from "../money/dec.js";
import { chargeAmount, exponentOf, money, toDec, type Money } from "../money/money.js";
import type { Quantities } from "../modes/modes.js";
import type { Gauge, RoadCwRule, RoadQuantities, TruckCapacity, WeightStep } from "../modes/road.js";
import { fuelIndexProblem, type FuelIndex, type FuelRule } from "../pricing/fuel.js";
import type { ChargeLine, RoadLineReceipt } from "../pricing/types.js";
import { toWire } from "../pricing/wire.js";
import { parseDoorKey } from "../places/postcodes.js";
import { zoneContains } from "../places/zones.js";
import type { NormalizedCargo, NormalizedPiece } from "../request/normalize.js";
import type { ChargeCategory, ChargeDef, RateLine, RateLineEnd, Tariff, WeightBand } from "../tariff/model.js";

/**
 * The guard's road checks (P1b road R6, review A M5), written apart from the engine's road code so a
 * shared mistake cannot pass both:
 *  - the chargeable weight, by its own small implementation of the greatest of three, two-high
 *    stacking (each piece under the stack height, the pair under the line's gauge height), and the weight
 *    steps — stacked and not stacked when a piece's stackability is unknown, which must agree;
 *  - what the line may carry: the request's doors inside the line's zones (lane_mismatch); every piece
 *    within the gauge, the groupage limits on every branch, one truck's payload and loading metres
 *    (over_capacity);
 *  - each road-rated line by its own scan: the weight band and its chained floor, the floater's row
 *    (or gap rule) or counted steps, the destination's toll zone; and receipts stating exactly those;
 *  - the floater's sell: its % of the option's sells of the line's fuel-bearing charges, rounded once
 *    (each of those sells is checked on its own), so the % the customer reads holds.
 */

/** What the road checks read beyond the rate line: the quote date and fuel indices, the doors, and the
 *  tariff a line's receipt names. */
export interface RoadFacts {
  as_of: string;
  fuel_indices: readonly FuelIndex[];
  origin: string;
  destination: string;
  cargo: NormalizedCargo;
  tariffOf: (l: ChargeLine, rl: RateLine) => Tariff | undefined;
}

/** The rate-line amount (before margin): the buy of a BUY line, the sell of a SELL line. */
const rawOf = (l: ChargeLine, rl: RateLine): Money | null => (rl.price_kind === "BUY" ? l.buy : l.sell);

// ── Chargeable weight, on its own ─────────────────────────────────────────────────────────────

const M3_PER_CFT = Dec.parse("0.028316846592");
const up6 = (a: Dec, b: Dec): Dec => Dec.divRound(a, b, 6, "CEILING").trimmed();
/** a ÷ 10^n, exactly. */
const tenth = (a: Dec, n: number): Dec => Dec.divRound(a, Dec.parse(`1${"0".repeat(n)}`), a.scale + n, "FLOOR").trimmed();
/** The stack height and the gauge height of a line (RoadCwRule and TruckCapacity both carry them). */
type Stacking = { stack_max_height_cm: Dec; stack_headroom_cm: Dec };
const stacks = (p: NormalizedPiece, s: Stacking, unknownAs: boolean): boolean =>
  p.height_cm.cmp(s.stack_max_height_cm) <= 0 && p.height_cm.add(p.height_cm).cmp(s.stack_headroom_cm) <= 0 && (p.stackable ?? unknownAs);
/** Floor area in m²: each piece line's footprint × its floor places (⌈qty ÷ 2⌉ when it stacks). */
function floorArea(pieces: readonly NormalizedPiece[], s: Stacking, unknownAs: boolean): Dec {
  let cm2 = Dec.ZERO;
  for (const p of pieces) {
    const places = stacks(p, s, unknownAs) ? (p.qty + 1) >> 1 : p.qty;
    cm2 = cm2.add(p.length_cm.mul(p.width_cm).mul(Dec.fromInt(places)));
  }
  return tenth(cm2, 4);
}
const upToStep = (kg: Dec, steps: readonly WeightStep[]): Dec => {
  const s = steps.find((x) => !x.up_to_kg || kg.cmp(x.up_to_kg) <= 0)!;
  return Dec.divRound(kg, s.step_kg, 0, "CEILING").mul(s.step_kg).trimmed();
};

function weighAlone(cargo: NormalizedCargo, rule: RoadCwRule, unknownAs: boolean): Omit<RoadQuantities, "stackability"> {
  const actual_kg = cargo.weight_kg_exact!.trimmed();
  const stated = cargo.stated_volume;
  const volume_m3 = cargo.pieces.length > 0
    ? tenth(cargo.pieces.reduce((acc, p) => acc.add(p.length_cm.mul(p.width_cm).mul(p.height_cm).mul(Dec.fromInt(p.qty))), Dec.ZERO), 6)
    : (stated!.unit === "cft" ? stated!.value.mul(M3_PER_CFT) : stated!.value).trimmed();
  const volume_kg = "kg_per_m3" in rule.volume
    ? volume_m3.mul(rule.volume.kg_per_m3).trimmed()
    : up6(volume_m3.mul(Dec.fromInt(1000)), rule.volume.dm3_per_kg);
  const floor_m2 = cargo.pieces.length > 0 ? floorArea(cargo.pieces, rule, unknownAs) : null;
  const ldm = floor_m2 && up6(floor_m2, rule.ldm_width_m);
  const ldm_kg = floor_m2 && rule.kg_per_ldm ? up6(floor_m2.mul(rule.kg_per_ldm), rule.ldm_width_m) : null;
  const most = [actual_kg, volume_kg, ldm_kg].filter((x): x is Dec => x !== null).reduce((a, b) => (b.cmp(a) > 0 ? b : a));
  return { actual_kg, volume_m3, volume_kg, floor_m2, ldm, ldm_kg, chargeable_kg: upToStep(most, rule.rounding) };
}

/** The branches the request leaves open: one when every piece says (or no loading-metre term), else
 *  stacked and not stacked. */
type Branches = { label: RoadQuantities["stackability"]; branches: Omit<RoadQuantities, "stackability">[] };

function cwBranches(cargo: NormalizedCargo, rule: RoadCwRule): Branches {
  if (rule.kg_per_ldm === null || cargo.pieces.length === 0) return { label: "NOT_USED", branches: [weighAlone(cargo, rule, false)] };
  if (cargo.pieces.every((p) => p.stackable !== null)) return { label: "STATED", branches: [weighAlone(cargo, rule, false)] };
  return { label: "UNKNOWN_SAME_BOTH_WAYS", branches: [weighAlone(cargo, rule, false), weighAlone(cargo, rule, true)] };
}

/** The chargeable weight an LTL line must carry: every open branch must give the same CW (a priced
 *  result implies it), and then the figures are the not-stacked ones. Throws when they disagree. */
export function roadQuantitiesAlone(cargo: NormalizedCargo, rule: RoadCwRule): RoadQuantities {
  const { label, branches } = cwBranches(cargo, rule);
  if (branches.some((b) => b.chargeable_kg.cmp(branches[0]!.chargeable_kg) !== 0)) {
    throw new Error("stackability decides the chargeable weight: the request must say");
  }
  return { ...branches[0]!, stackability: label };
}

// ── What the line may carry, and where ────────────────────────────────────────────────────────

function endHolds(tariff: Tariff, end: RateLineEnd, place: string): boolean {
  if (!("zone" in end)) return true; // sea and air lanes are matched on codes, not checked here
  const door = parseDoorKey(place);
  const zone = Object.hasOwn(tariff.zones, end.zone) ? tariff.zones[end.zone] : undefined;
  return !!door && !!zone && zoneContains(zone, door);
}

const overGauge = (p: NormalizedPiece, g: Gauge): boolean => {
  const [long, short] = p.length_cm.cmp(p.width_cm) >= 0 ? [p.length_cm, p.width_cm] : [p.width_cm, p.length_cm];
  return long.cmp(g.max_piece_length_cm) > 0 || short.cmp(g.max_piece_width_cm) > 0 || p.height_cm.cmp(g.max_piece_height_cm) > 0;
};

function overTruck(cargo: NormalizedCargo, t: TruckCapacity): boolean {
  if (cargo.weight_kg_exact === null || cargo.weight_kg_exact.cmp(t.max_payload_kg) > 0) return true;
  if (cargo.pieces.length === 0) return false;
  const ldm = (unknownAs: boolean) => up6(floorArea(cargo.pieces, t, unknownAs), t.ldm_width_m);
  return [ldm(false), ldm(true)].some((x) => x.cmp(t.max_ldm) > 0); // a priced quote fits on every open branch
}

/** The road violations of one rate line for this request (none for sea and air lines). */
export function roadFitViolations(rl: RateLine, tariff: Tariff, f: RoadFacts): ("lane_mismatch" | "over_capacity")[] {
  const out: ("lane_mismatch" | "over_capacity")[] = [];
  if (!endHolds(tariff, rl.origin, f.origin) || !endHolds(tariff, rl.destination, f.destination)) out.push("lane_mismatch");
  const gauge = rl.gauge;
  let over = (gauge !== null && f.cargo.pieces.some((p) => overGauge(p, gauge))) || (rl.truck !== null && overTruck(f.cargo, rl.truck));
  if (rl.road_cw && rl.groupage_limits) {
    const { max_cw_kg, max_ldm } = rl.groupage_limits;
    const overLimits = (b: Omit<RoadQuantities, "stackability">) =>
      b.chargeable_kg.cmp(max_cw_kg) > 0 || (max_ldm !== null && b.ldm !== null && b.ldm.cmp(max_ldm) > 0);
    over ||= cwBranches(f.cargo, rl.road_cw).branches.some(overLimits); // a priced quote fits on every open branch
  }
  if (over) out.push("over_capacity");
  return out;
}

// ── Road-rated lines, each by its own scan ────────────────────────────────────────────────────

/** What a road-rated line (banded freight, floater, zone toll) must show: rate, quantity, amount (before
 *  margin), clamp and its receipt facts. */
export interface RoadLineExpectation {
  rate: Dec;
  qty: Dec;
  minor: bigint;
  clamped: "min" | "max" | null;
  facts: Pick<RoadLineReceipt, "band" | "fuel" | "toll">;
  /** The floater only: its sell, and the categories of the charges it is a % of (the margin rule is
   *  named on it when the rule applies to one of them); null on every other line. */
  sale: { sell: Money; base_categories: ChargeCategory[] } | null;
}

const hundredKg = (kg: Dec): Dec => Dec.of(kg.coef, kg.scale + 2).trimmed();
function clampMinor(exact: bigint, ch: ChargeDef): { minor: bigint; clamped: "min" | "max" | null } {
  if (ch.min && exact < ch.min.minor) return { minor: ch.min.minor, clamped: "min" };
  if (ch.max && exact > ch.max.minor) return { minor: ch.max.minor, clamped: "max" };
  return { minor: exact, clamped: null };
}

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
    sale: null,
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
 *  base is the option's own amounts of the line's fuel-bearing charges (buy on a BUY line), and its sell
 *  the % of their sells. A floater has no min or max (tariff load). */
function floaterByScan(ch: ChargeDef, rl: RateLine, l: ChargeLine, option: readonly ChargeLine[], f: RoadFacts): RoadLineExpectation {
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
    const byRule = lower && upper && rule.between_rows ? (rule.between_rows === "LOWER" ? lower : upper) : undefined;
    const chosen = holding.length === 1 ? holding[0] : byRule;
    if (!chosen) throw new Error("no fuel table row for the index");
    if (holding.length !== 1) between_rows = rule.between_rows;
    pct = chosen.pct;
    row = { from: chosen.from, to: chosen.to };
  } else {
    steps = countSteps(rule, index.value);
    pct = rule.start_pct.add(rule.step_pct.mul(Dec.fromInt(steps))).trimmed();
  }
  const bearing = rl.charges.filter((c) => c.fuel_bearing);
  let base = 0n;
  let sellBase = 0n;
  for (const x of option) {
    const sameLine = x.receipt.tariff_id === l.receipt.tariff_id && x.receipt.rate_line_id === rl.id;
    if (sameLine && bearing.some((c) => c.id === x.receipt.charge_id)) {
      base += rawOf(x, rl)?.minor ?? 0n;
      sellBase += x.sell.minor;
    }
  }
  const qty = Dec.of(base, exponentOf(ch.currency));
  const rate = Dec.of(pct.coef, pct.scale + 2).trimmed();
  const sell_base = money(sellBase, ch.currency);
  const fuel = {
    series: rule.series, index_value: index.value, unit: index.unit, period: index.period, as_of: index.as_of,
    rule: rule.kind, row, steps, between_rows, pct, sell_base,
  };
  const sale = { sell: chargeAmount(rate, toDec(sell_base), ch.currency), base_categories: bearing.map((c) => c.category) };
  return { rate, qty, minor: chargeAmount(rate, qty, ch.currency).minor, clamped: null, facts: { band: null, fuel, toll: null }, sale };
}

/** A zone toll: the destination door's zone found by scanning the charge's zone table. */
function tollByScan(ch: ChargeDef, rl: RateLine, l: ChargeLine, q: Quantities, f: RoadFacts): RoadLineExpectation {
  const zr = ch.zone_rates!;
  const door = parseDoorKey(f.destination);
  const table = f.tariffOf(l, rl)?.zone_tables[zr.table];
  const zones = door && table ? table.zones.filter((z) => zoneContains(z, door)) : [];
  if (zones.length !== 1 || !q.road) throw new Error("no toll zone for the destination");
  const rate = zr.rates[zones[0]!.id]!;
  const qty = hundredKg(q.road.chargeable_kg);
  const c = clampMinor(chargeAmount(rate, qty, ch.currency).minor, ch);
  return { rate, qty, ...c, facts: { band: null, fuel: null, toll: { zone_table: zr.table, zone: zones[0]!.id } }, sale: null };
}

export function roadExpectation(
  ch: ChargeDef,
  rl: RateLine,
  l: ChargeLine,
  option: readonly ChargeLine[],
  f: RoadFacts,
  q: Quantities,
): RoadLineExpectation | null {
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
export function roadReceiptHolds(r: RoadLineReceipt | undefined, q: Quantities, road: RoadLineExpectation | null): boolean {
  const facts = road?.facts ?? { band: null, fuel: null, toll: null };
  const want = q.road || road ? { cw: q.road ?? null, ...facts } : undefined;
  return JSON.stringify(toWire(r)) === JSON.stringify(toWire(want));
}

