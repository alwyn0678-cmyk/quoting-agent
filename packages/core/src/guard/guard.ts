import { Dec } from "../money/dec.js";
import { chargeAmount, exponentOf, type Money } from "../money/money.js";
import { teuOf, type IsoType } from "../places/equipment.js";
import { modeModule, type Quantities } from "../modes/modes.js";
import { appliesTo, lineSell, selectMarginRule, type MarginRule } from "../margin/margin.js";
import { toWire } from "../pricing/wire.js";
import { price, type PriceInput, type PricingContext } from "../pricing/engine.js";
import type { ChargeLine, PricingResult, RouteOption } from "../pricing/types.js";
import { SHIPMENT_LEVEL, type ChargeDef, type RateLine, type Tariff } from "../tariff/model.js";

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
  | "container_count";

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
 *    receipt whose input is that subtotal (its output is what is added);
 *  - every line's receipt names a tariff in THIS snapshot with the same content hash (provenance);
 *  - no line is sold below its buy (all margin kinds are non-negative);
 *  - no option is valid before the as-of date;
 *  - no option's quote total is 0 (a free quote is a data or cargo error, never an offer);
 *  - every charge line, recomputed alone (close-out A6): its quantity follows from the REQUEST
 *    (container lines: the requested count of that type → container_count), its amount is
 *    clamp(round(tariff rate × quantity)), and its sell is the tenant's margin rule on its own buy.
 * Engine-generated adjustments (MARGIN_FLAT, MARGIN_ADJ) are covered by the sum invariants and the
 * re-derivation only.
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
    checkOption(o, result.quote_currency, hashes, ctx.as_of, v);
    checkLines(o, facts, v);
  }
  return [...v];
}

/** What a line can be recomputed from: the snapshot's rate lines, the request, the tenant's rule. */
interface Facts {
  lines: Map<string, RateLine>;
  containers: Map<IsoType, number>;
  quantities: Quantities;
  rule: MarginRule | null;
}

const lineKey = (tariffId: string, lineId: string) => `${tariffId}\u0000${lineId}`;

function recomputeFacts(input: PriceInput, tariffs: readonly Tariff[], ctx: PricingContext): Facts {
  const lines = new Map<string, RateLine>();
  for (const t of tariffs) for (const l of t.lines) lines.set(lineKey(t.id, l.id), l);
  const containers = new Map<IsoType, number>();
  for (const c of input.cargo.containers) if (c.iso) containers.set(c.iso, (containers.get(c.iso) ?? 0) + c.qty);
  const sel = selectMarginRule(ctx.margin_rules, { mode: input.mode, origin: input.origin, destination: input.destination, groups: ctx.port_groups });
  // A priced result implies a complete request, so the mode module yields its quantities.
  return { lines, containers, quantities: modeModule(input.mode)!.quantities(input.cargo), rule: sel.kind === "rule" ? sel.rule : null };
}

/** The rate-line amount (before margin): the buy of a BUY line, the sell of a SELL line. */
const rawOf = (l: ChargeLine, rl: RateLine): Money | null => (rl.price_kind === "BUY" ? l.buy : l.sell);

function expectedQty(ch: ChargeDef, rl: RateLine, l: ChargeLine, option: readonly ChargeLine[], f: Facts): Dec | null {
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
      return f.quantities.revenue_tons;
    case "PER_CBM":
      return f.quantities.volume_cbm;
    case "PER_TON":
      return f.quantities.weight_tonnes;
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

function checkLines(o: RouteOption, f: Facts, v: Set<GuardViolation>): void {
  const option = o.legs.flatMap((leg) => leg.lines);
  for (const l of option) {
    try {
      const rl = l.receipt.rate_line_id === null ? undefined : f.lines.get(lineKey(l.receipt.tariff_id, l.receipt.rate_line_id));
      const ch = rl?.charges.find((c) => c.id === l.receipt.charge_id);
      if (!rl || !ch || !(l.qty instanceof Dec) || !(l.rate instanceof Dec) || l.rate.cmp(ch.rate) !== 0) {
        v.add("line_recompute");
        continue;
      }
      const shipmentLevel = SHIPMENT_LEVEL.has(ch.basis);
      if (l.equipment !== (shipmentLevel ? null : rl.equipment)) v.add("line_recompute");
      // 1. Quantity from the request.
      const want = expectedQty(ch, rl, l, option, f);
      if (want === null || l.qty.cmp(want) !== 0) v.add(ch.basis === "PER_CONTAINER" || ch.basis === "PER_TEU" ? "container_count" : "line_recompute");
      // 2. Amount = clamp(round(rate × the line's quantity)), one rounding, then the charge's min/max.
      const exact = chargeAmount(ch.rate, l.qty, ch.currency).minor;
      const amount = ch.min && exact < ch.min.minor ? ch.min.minor : ch.max && exact > ch.max.minor ? ch.max.minor : exact;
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

function checkOption(o: RouteOption, quote: string, hashes: Map<string, string>, asOf: string, v: Set<GuardViolation>): void {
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
