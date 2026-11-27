import { z } from "zod";
import { Dec } from "../money/dec.js";
import { exponentOf, fromMajor, isCurrency, money, toDec, type Currency, type Money } from "../money/money.js";
import { laneEndScore, type LaneEnd, type PortGroups } from "../places/places.js";
import {
  ChargeCategorySchema,
  IdSchema,
  LaneEndSchema,
  NonNegDecimalSchema,
  TariffModeSchema,
  type ChargeCategory,
  type TariffMode,
} from "../tariff/model.js";

/**
 * Margin rules turn BUY rates into SELL prices. Formulas (spec §16.2), each with ONE rounding (half
 * away from zero) to the line currency's minor unit, computed on the line's own buy — never on a
 * running total, so rules cannot compound:
 *   MARKUP_ON_BUY  sell = buy × (1 + m)          m ∈ [0, 10]
 *   GROSS_MARGIN   sell = buy / (1 − m)          m ∈ [0, 0.95]   (m is the margin share of the sell)
 *   FLAT           one shipment-level MARGIN_FLAT line of `value` in `currency`; lines sell at buy
 * A minimum margin (quote currency) is enforced by the engine after FX, as a separate line.
 * Selection uses the same dominance partial order as tariffs, over the TENANT's port groups; an
 * unresolved tie or a group the tenant does not define is a configuration error, never a silent pick.
 * Wire form (tenant config): `loadMarginRules` validates it completely, like `loadTariff`.
 */

export interface MarginRule {
  id: string;
  match: { mode?: TariffMode; origin?: LaneEnd; destination?: LaneEnd };
  kind: "MARKUP_ON_BUY" | "GROSS_MARGIN" | "FLAT";
  value: Dec;
  /** Required for FLAT. */
  currency?: Currency;
  min_margin?: Money;
  applies_to: ChargeCategory[] | "ALL";
  priority: number;
}

export function validateMarginRule(r: MarginRule): string[] {
  const errors: string[] = [];
  const within = (lo: string, hi: string) => r.value.cmp(Dec.parse(lo)) >= 0 && r.value.cmp(Dec.parse(hi)) <= 0;
  if (r.kind === "MARKUP_ON_BUY" && !within("0", "10")) errors.push(`margin rule '${r.id}': MARKUP_ON_BUY must be in [0, 10]`);
  if (r.kind === "GROSS_MARGIN" && !within("0", "0.95")) errors.push(`margin rule '${r.id}': GROSS_MARGIN must be in [0, 0.95]`);
  // An empty or misspelt list applies to nothing, i.e. sells at cost — also for rules built in code.
  const known: readonly string[] = ChargeCategorySchema.options;
  if (r.applies_to !== "ALL" && (r.applies_to.length === 0 || r.applies_to.some((c) => !known.includes(c)))) {
    errors.push(`margin rule '${r.id}': applies_to must be ALL or a non-empty list of known categories`);
  }
  if (r.kind === "FLAT") {
    // A flat fee IS the margin; a minimum on top would always add a second charge (pricing review #4).
    if (r.min_margin) errors.push(`margin rule '${r.id}': FLAT rules cannot carry min_margin`);
    if (!r.currency) errors.push(`margin rule '${r.id}': FLAT needs a currency`);
    else {
      try {
        fromMajor(r.value.toString(), r.currency);
      } catch {
        errors.push(`margin rule '${r.id}': FLAT value not representable in ${r.currency}`);
      }
    }
  }
  return errors;
}

export const MarginRuleWireSchema = z.object({
  id: IdSchema,
  match: z.object({ mode: TariffModeSchema.optional(), origin: LaneEndSchema.optional(), destination: LaneEndSchema.optional() }).strict(),
  kind: z.enum(["MARKUP_ON_BUY", "GROSS_MARGIN", "FLAT"]),
  value: NonNegDecimalSchema,
  currency: z.string().length(3).optional(),
  min_margin: z.object({ amount: NonNegDecimalSchema, currency: z.string().length(3) }).strict().optional(),
  // A non-empty list of known categories, or ALL: an empty or misspelt list would sell at cost.
  applies_to: z.union([z.literal("ALL"), z.array(ChargeCategorySchema).min(1).max(ChargeCategorySchema.options.length)]),
  priority: z.number().int().min(-1000).max(1000),
}).strict();
export const MarginRulesWireSchema = z.array(MarginRuleWireSchema).max(500);
export type MarginRuleWire = z.infer<typeof MarginRuleWireSchema>;

export type MarginRulesLoadResult = { ok: true; rules: MarginRule[] } | { ok: false; errors: string[] };

/** Validate a tenant's margin rules completely (fail closed, every error named) → in-memory rules. */
export function loadMarginRules(input: unknown): MarginRulesLoadResult {
  const parsed = MarginRulesWireSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `margin_rules.${i.path.join(".")}: ${i.message}`) };
  }
  const errors: string[] = [];
  const ids = new Set<string>();
  const rules: MarginRule[] = [];
  for (const w of parsed.data) {
    if (ids.has(w.id)) errors.push(`duplicate margin rule id '${w.id}'`);
    ids.add(w.id);
    let currency: Currency | undefined;
    if (w.currency !== undefined) {
      if (w.kind !== "FLAT") errors.push(`margin rule '${w.id}': currency only allowed with FLAT`);
      else if (!isCurrency(w.currency)) errors.push(`margin rule '${w.id}': unsupported currency '${w.currency}'`);
      else currency = w.currency;
    }
    let min_margin: Money | undefined;
    if (w.min_margin) {
      if (!isCurrency(w.min_margin.currency)) errors.push(`margin rule '${w.id}': unsupported min_margin currency '${w.min_margin.currency}'`);
      else {
        try {
          min_margin = fromMajor(w.min_margin.amount, w.min_margin.currency);
        } catch {
          errors.push(`margin rule '${w.id}': min_margin '${w.min_margin.amount}' exceeds ${w.min_margin.currency} precision`);
        }
      }
    }
    const rule: MarginRule = {
      id: w.id,
      match: w.match,
      kind: w.kind,
      value: Dec.parse(w.value),
      ...(currency ? { currency } : {}),
      ...(min_margin ? { min_margin } : {}),
      applies_to: w.applies_to,
      priority: w.priority,
    };
    errors.push(...validateMarginRule(rule)); // value ranges, FLAT currency and representability
    rules.push(rule);
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, rules };
}

type Scored = { rule: MarginRule; s: [number, number, number] };

export type MarginSelection =
  | { kind: "rule"; rule: MarginRule }
  | { kind: "none" }
  | { kind: "ambiguous"; rule_ids: string[] }
  | { kind: "invalid"; errors: string[] };

export function selectMarginRule(
  rules: readonly MarginRule[],
  q: { mode: TariffMode; origin: string; destination: string; groups: PortGroups },
): MarginSelection {
  const errors = rules.flatMap(validateMarginRule);
  // A group the tenant does not define would make its rule silently never match (close-out A5).
  for (const r of rules) {
    for (const end of [r.match.origin, r.match.destination]) {
      if (end && "group" in end && !Object.hasOwn(q.groups, end.group)) errors.push(`margin rule '${r.id}': unknown port group '${end.group}'`);
    }
  }
  if (errors.length > 0) return { kind: "invalid", errors };
  const scored: Scored[] = [];
  for (const rule of rules) {
    if (rule.match.mode && rule.match.mode !== q.mode) continue;
    const o = rule.match.origin ? laneEndScore(rule.match.origin, q.origin, q.groups) : 0;
    const d = rule.match.destination ? laneEndScore(rule.match.destination, q.destination, q.groups) : 0;
    if (o === null || d === null) continue;
    scored.push({ rule, s: [rule.match.mode ? 1 : 0, o, d] });
  }
  if (scored.length === 0) return { kind: "none" };
  const dominates = (a: Scored, b: Scored) =>
    a.s.every((v, i) => v >= b.s[i]!) && a.s.some((v, i) => v > b.s[i]!);
  const front = scored.filter((c) => !scored.some((o) => o !== c && dominates(o, c)));
  const top = Math.max(...front.map((c) => c.rule.priority));
  const winners = front.filter((c) => c.rule.priority === top);
  if (winners.length !== 1) return { kind: "ambiguous", rule_ids: winners.map((w) => w.rule.id).sort() };
  return { kind: "rule", rule: winners[0]!.rule };
}

export function appliesTo(rule: MarginRule, category: ChargeCategory): boolean {
  return rule.applies_to === "ALL" || rule.applies_to.includes(category);
}

/** Sell for one BUY line under `rule` (identity when the rule does not apply to the category or is FLAT). */
export function lineSell(buy: Money, category: ChargeCategory, rule: MarginRule): Money {
  if (rule.kind === "FLAT" || !appliesTo(rule, category)) return buy;
  const exp = exponentOf(buy.currency);
  const b = toDec(buy);
  const sell =
    rule.kind === "MARKUP_ON_BUY"
      ? b.mul(Dec.ONE.add(rule.value)).round(exp, "HALF_AWAY_FROM_ZERO")
      : Dec.divRound(b, Dec.ONE.sub(rule.value), exp, "HALF_AWAY_FROM_ZERO");
  return money(sell.coefAt(exp), buy.currency);
}
