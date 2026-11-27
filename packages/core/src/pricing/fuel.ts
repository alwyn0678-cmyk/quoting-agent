import { z } from "zod";
import { Dec } from "../money/dec.js";
import { dayNumber, isIsoDate } from "../time/dates.js";

/**
 * Diesel floaters (P1b road, design §4; research R15–R19, D8, W7, W8, W10, W11; ASSUMPTIONS.md L28–L33).
 * A tariff's fuel rule turns the tenant's index snapshot for one series into a surcharge percentage:
 *   TABLE — index bands → %, written as the source writes them (inclusive from–to at the table's
 *           `resolution`, e.g. 0.01 €/100 l or 1 €/1000 l) and held half-open [from, to + resolution);
 *           a gap or an overlap fails the load (D5) — never a nearest-row guess;
 *   STEP  — start % + steps × step %, where a step is `increment_pct` % of the base index: INCLUSIVE
 *           counts every increment reached (⌊Δ ÷ inc⌋, W8), EXCLUSIVE only those exceeded ("more than
 *           2 %", ⌈Δ ÷ inc⌉ − 1, W10); never below 0 steps. Both are exact rational roundings.
 * The percentage applies to the line's fuel-bearing charges (engine); the amount is rounded once.
 * The index snapshot is fresh like FX: dated on or before the quote, and at most the rule's
 * `max_age_days` (default 7: weekly series) old.
 */

export const DEFAULT_FUEL_MAX_AGE_DAYS = 7;
export const MAX_FUEL_ROWS = 200;

const dec = z.string().max(16).regex(/^\d{1,12}(\.\d{1,8})?$/, "non-negative decimal string (≤ 16 chars)");

export const FuelRuleWireSchema = z.object({
  series: z.string().min(1).max(60),
  unit: z.string().min(1).max(30),
  max_age_days: z.number().int().min(0).max(120).optional(),
  rule: z.union([
    z.object({
      kind: z.literal("TABLE"),
      resolution: dec,
      rows: z.array(z.object({ from: dec, to: dec.optional(), pct: dec }).strict()).min(1).max(MAX_FUEL_ROWS),
    }).strict(),
    z.object({
      kind: z.literal("STEP"),
      base_index: dec,
      increment_pct: dec,
      start_pct: dec,
      step_pct: dec,
      boundary: z.enum(["INCLUSIVE", "EXCLUSIVE"]),
    }).strict(),
  ]),
}).strict();
export type FuelRuleWire = z.infer<typeof FuelRuleWireSchema>;

export interface FuelRow {
  from: Dec;
  /** Inclusive top as written; null on an open last row. */
  to: Dec | null;
  /** to + resolution (exclusive); null on an open last row. */
  below: Dec | null;
  pct: Dec;
}

export type FuelRule = { series: string; unit: string; max_age_days: number } & (
  | { kind: "TABLE"; rows: FuelRow[] }
  | { kind: "STEP"; base_index: Dec; increment_pct: Dec; start_pct: Dec; step_pct: Dec; boundary: "INCLUSIVE" | "EXCLUSIVE" }
);

/** The tenant's snapshot of one fuel index (PricingContext.fuel_indices). */
export interface FuelIndex {
  series: string;
  value: Dec;
  unit: string;
  /** The period the value belongs to, as published ("KW49 2026", "2026-10"). */
  period: string;
  /** Publication date (YYYY-MM-DD). */
  as_of: string;
}

/** Validate a wire fuel rule completely; errors are prefixed with `at`. */
export function loadFuelRule(at: string, w: FuelRuleWire, errors: string[]): FuelRule {
  const base = { series: w.series, unit: w.unit, max_age_days: w.max_age_days ?? DEFAULT_FUEL_MAX_AGE_DAYS };
  if (w.rule.kind === "STEP") {
    const r = w.rule;
    const rule = { ...base, kind: "STEP" as const, base_index: Dec.parse(r.base_index), increment_pct: Dec.parse(r.increment_pct), start_pct: Dec.parse(r.start_pct), step_pct: Dec.parse(r.step_pct), boundary: r.boundary };
    if (rule.base_index.isZero()) errors.push(`${at}: fuel step base_index must be > 0`);
    if (rule.increment_pct.isZero()) errors.push(`${at}: fuel step increment_pct must be > 0`);
    return rule;
  }
  const resolution = Dec.parse(w.rule.resolution);
  if (resolution.isZero()) errors.push(`${at}: fuel table resolution must be > 0`);
  const rows: FuelRow[] = [];
  for (const [i, r] of w.rule.rows.entries()) {
    const from = Dec.parse(r.from);
    const to = r.to === undefined ? null : Dec.parse(r.to);
    if (to && to.cmp(from) < 0) errors.push(`${at}: fuel table row ${r.from}–${r.to} ends before it starts`);
    if (to === null && i < w.rule.rows.length - 1) errors.push(`${at}: only the last fuel table row may be open-ended`);
    const prev = rows[i - 1];
    if (prev?.below && prev.to) {
      const c = from.cmp(prev.below);
      if (c > 0) errors.push(`${at}: fuel table leaves a gap between ${prev.to} and ${from}`);
      if (c < 0) errors.push(`${at}: fuel table rows overlap at ${from}`);
    }
    rows.push({ from, to, below: to ? to.add(resolution) : null, pct: Dec.parse(r.pct) });
  }
  return { ...base, kind: "TABLE", rows };
}

/** Why a snapshot cannot be used for `rule` on `asOf`; null when it can. */
export function fuelIndexProblem(rule: FuelRule, index: FuelIndex | undefined, chargeId: string, asOf: string): string | null {
  if (!index) return `no fuel index '${rule.series}' is configured`;
  if (index.unit !== rule.unit) return `fuel index '${rule.series}' is in ${index.unit}, the rule of charge '${chargeId}' in ${rule.unit}`;
  if (!isIsoDate(index.as_of) || index.value.isNegative()) return `fuel index '${rule.series}' is malformed`;
  const age = dayNumber(asOf) - dayNumber(index.as_of);
  const fresh = age < 0 ? "future" : age > rule.max_age_days ? "stale" : null;
  return fresh ? `fuel index '${rule.series}' of ${index.as_of} is ${fresh} relative to ${asOf} (max ${rule.max_age_days} days)` : null;
}

export type FuelRate =
  | { pct: Dec; row: { from: Dec; to: Dec | null }; steps: null }
  | { pct: Dec; row: null; steps: number };

/** The surcharge % for an index value; null when a table has no row for it. */
export function fuelRate(rule: FuelRule, value: Dec): FuelRate | null {
  if (rule.kind === "TABLE") {
    const row = rule.rows.find((r) => value.cmp(r.from) >= 0 && (r.below === null || value.cmp(r.below) < 0));
    return row ? { pct: row.pct, row: { from: row.from, to: row.to }, steps: null } : null;
  }
  // steps = (P − base) ÷ (base × increment% ÷ 100), rounded once, exactly.
  const over = value.sub(rule.base_index).mul(Dec.fromInt(100));
  const increment = rule.base_index.mul(rule.increment_pct);
  const counted = rule.boundary === "INCLUSIVE" ? Dec.divRound(over, increment, 0, "FLOOR") : Dec.divRound(over, increment, 0, "CEILING").sub(Dec.ONE);
  const steps = counted.isNegative() ? 0 : Number(counted.coef);
  return { pct: rule.start_pct.add(rule.step_pct.mul(Dec.fromInt(steps))).trimmed(), row: null, steps };
}
