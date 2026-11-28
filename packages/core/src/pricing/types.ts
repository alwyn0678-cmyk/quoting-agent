import type { Dec } from "../money/dec.js";
import type { Money, Currency } from "../money/money.js";
import type { FxReceipt } from "../money/fx.js";
import type { IsoType } from "../places/equipment.js";
import type { ChargeBasis, ChargeCategory, TariffMode } from "../tariff/model.js";
import type { AirQuantities, Quantities } from "../modes/modes.js";
import type { RoadQuantities } from "../modes/road.js";
import type { RequestField } from "../request/schema.js";

/** An air line's quantities (its rate line's divisor) and, for weight-break freight, how it was rated. */
export interface AirLineReceipt extends AirQuantities {
  /** Weight-break freight only (null on every other air line). */
  weight_break: {
    /** The break used: its minimum kg (0 = N, the charge's own rate). */
    break_min_kg: Dec;
    /** The weight the break's rate was applied to (a higher break's minimum when bumped). */
    rated_kg: Dec;
    /** M was charged because the break's amount was lower. */
    minimum_applied: boolean;
  } | null;
}

/** How a road line was rated (P1b road): the chargeable weight it rests on; for banded freight the band
 *  and whether the band floor or the minimum decided the amount; for the floater its index; for a
 *  zone toll its zone. */
export interface RoadLineReceipt {
  /** LTL lines: the rate line's chargeable weight; null on FTL lines. */
  cw: RoadQuantities | null;
  band: {
    from_kg: Dec;
    /** The band's inclusive top as written; null for an open last band. */
    to_kg: Dec | null;
    basis: "PER_100KG" | "PER_SHIPMENT";
    /** The previous band's maximum was charged (CARRIER_FLOOR, research R12). */
    floor_applied: boolean;
    /** The charge's minimum was charged. */
    minimum_applied: boolean;
  } | null;
  /** The diesel floater line: the index snapshot it used, the row (TABLE) or step count (STEP), and
   *  the sell base its % is of. */
  fuel: FuelReceipt | null;
  /** A toll by destination zone: the zone table and the destination door's zone. */
  toll: { zone_table: string; zone: string } | null;
}

export interface FuelReceipt {
  series: string;
  index_value: Dec;
  unit: string;
  period: string;
  as_of: string;
  rule: "TABLE" | "STEP";
  row: { from: Dec; to: Dec | null } | null;
  steps: number | null;
  /** The table's gap rule, when the index fell in a gap and the rule placed it in `row`; else null. */
  between_rows: "LOWER" | "UPPER" | null;
  pct: Dec;
  /** The sells of the line's fuel-bearing charges — the freight the customer sees. The floater's sell is
   *  pct × sell_base, rounded once, so the % the customer reads holds on it (final review); its buy (a
   *  BUY line) is pct × the same charges' buy, its quantity. */
  sell_base: Money;
}

/** Everything needed to reproduce one line from the tariff snapshot alone. */
export interface ChargeReceipt {
  tariff_id: string;
  tariff_version: string;
  content_hash: string;
  /** null for engine-generated margin lines. */
  rate_line_id: string | null;
  charge_id: string;
  source_ref: string | null;
  margin_rule_id: string | null;
  rounding: "HALF_AWAY_FROM_ZERO";
  /** AIR charge lines only — absent for every other mode, so their receipts (and option ids) are unchanged. */
  air?: AirLineReceipt;
  /** Road lines that rest on road facts only (every LTL line) — absent otherwise, so other receipts are unchanged. */
  road?: RoadLineReceipt;
}

export interface ChargeLine {
  id: string;
  code: string;
  description: string;
  category: ChargeCategory | "MARGIN";
  basis: ChargeBasis | "MARGIN";
  equipment: IsoType | null;
  qty: Dec;
  rate: Dec;
  /** Cost (BUY offers); null for SELL tariffs and margin lines. Never sent to browsers. */
  buy: Money | null;
  sell: Money;
  clamped: "min" | "max" | null;
  receipt: ChargeReceipt;
}

export interface Leg {
  mode: TariffMode;
  origin: string;
  destination: string;
  quantities: Quantities;
  lines: ChargeLine[];
}

export interface RouteOption {
  id: string;
  offer_key: string;
  carrier: string;
  tariff_id: string;
  price_kind: "BUY" | "SELL";
  legs: Leg[];
  /** Shipment-level, engine-generated lines (MARGIN_FLAT, MARGIN_ADJ). */
  adjustments: ChargeLine[];
  totals: { by_currency: Money[]; quote: Money };
  fx_conversions: FxReceipt[];
  transit_days: number | null;
  /** How long the offer stands: min(as-of + the tenant's validity days, every rate line's end). */
  valid_until: string;
  /** A forward rate only — its rate lines start after the as-of: the latest start among them. The draft
   *  states it ("Rates apply to cargo ready from …"). Absent otherwise, so every other option keeps its
   *  exact previous shape (and id). */
  rates_valid_from?: string;
}

export interface PricingTrace {
  /** The quote date: FX and fuel-index freshness and the quote's validity are measured from it. */
  as_of: string;
  /** The date every rate line must be valid on: the cargo ready date when the request states one on or
   *  after the as-of, else the as-of (ASSUMPTIONS.md H4). */
  pricing_date: string;
  /** Which date the pricing date is. */
  pricing_date_source: "ready_date" | "as_of";
  considered: number;
  excluded: { key: string; reason: string }[];
  margin_rule_ids: string[];
  fx_age_days: number | null;
  /** The company settings version the context was built from (hosted only; absent offline). */
  settings_version?: number;
}

export type UnpriceableReason =
  | "out_of_scope_mode"
  | "missing_required_field"
  | "out_of_scope_lane"
  | "out_of_scope_container"
  | "rate_expired"
  | "rate_not_yet_valid"
  | "ambiguous_request"
  | "tariff_config_error"
  | "pricing_capacity_exceeded"
  | "fx_invalid"
  | "fx_missing_rate"
  | "request_too_large";

export type PricingResult =
  | { kind: "priced"; quote_currency: Currency; candidates: RouteOption[]; presented: string[]; trace: PricingTrace }
  | {
      kind: "unpriceable";
      reason: UnpriceableReason;
      detail: string;
      /** The fields a clarification should ask for, when pricing found one missing (road: `stackable`). */
      missing_fields?: RequestField[];
      trace: PricingTrace;
    };
