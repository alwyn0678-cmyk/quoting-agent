import type { ChargeWire, RateLineWire, TariffWire } from "../tariff/model.js";
import type { ZoneTableWire } from "../places/zones.js";
import { normalizeCargo } from "../request/normalize.js";
import type { Cargo, Piece } from "../request/schema.js";
import type { PriceInput, PricingContext } from "./engine.js";

/**
 * Test support for road pricing (P1b road R4–R6): the research's worked examples as tariff data
 * (docs/research/road-eu-pricing-worked-examples.md). Every rate here is INVENTED there unless a test
 * says otherwise; zone DE-2 is DHL-BE's verified DE Maut Zone 2 prefix list (R14), DE-4 holds "01" (W15).
 */

export const DE_ZONE_2 = {
  prefixes: ["34", "60", "61", "63", "64", "97"],
  ranges: [{ from: "26", to: "31" }, { from: "36", to: "38" }, { from: "66", to: "69" }, { from: "74", to: "77" }],
};
export const ROAD_ZONES: Record<string, ZoneTableWire> = {
  "NL-ORIGIN": [{ id: "NL", country: "NL", prefix_len: 1, ranges: [{ from: "1", to: "9" }] }],
  "DE-DEST": [{ id: "DE-2", country: "DE", prefix_len: 2, ...DE_ZONE_2 }, { id: "DE-4", country: "DE", prefix_len: 2, prefixes: ["01"] }],
};

export const band = (from_kg: string, to_kg: string | null, rate: string, basis: "PER_100KG" | "PER_SHIPMENT" = "PER_100KG") =>
  ({ from_kg, ...(to_kg === null ? {} : { to_kg }), basis, rate });

/** W6: per 100 kg, band A 0–1,000 kg €12.00, band B 1,001–2,500 kg €9.50, minimum €45.00. */
export const W6_FREIGHT: ChargeWire = {
  id: "FRT", code: "FRT", description: "Groupage freight", category: "FREIGHT", basis: "WEIGHT_BAND", currency: "EUR",
  min: "45.00", bands: [band("0", "1000", "12.00"), band("1001", "2500", "9.50")],
};

/** NL → DE zone 2 groupage on DSV-NL factors (330 kg/m³, 1,850 kg/ldm), weights up to the next 100 kg. */
export const ltlLine = (over: Partial<RateLineWire> = {}): RateLineWire => ({
  id: "G-NL-DE2", offer_id: "G1", mode: "LTL", carrier: "Linkroad", origin: { zone: "NL" }, destination: { zone: "DE-2" },
  priority: 0, price_kind: "SELL", transit_days: 2, source_ref: "linkroad.xlsx!G1",
  chargeable_weight: { kg_per_m3: "330", kg_per_ldm: "1850", rounding: [{ step_kg: "100" }] },
  groupage_limits: { max_cw_kg: "2500" },
  charges: [W6_FREIGHT],
  ...over,
});

export const ftlLine = (over: Partial<RateLineWire> = {}): RateLineWire => ({
  id: "F-NL-DE2", offer_id: "F1", mode: "FTL", carrier: "Linkroad", origin: { zone: "NL" }, destination: { zone: "DE-2" },
  priority: 0, price_kind: "SELL", transit_days: 1, source_ref: "linkroad.xlsx!F1",
  charges: [{ id: "TRK", code: "TRK", description: "Full truck", category: "FREIGHT", basis: "PER_TRUCK", rate: "850.00", currency: "EUR" }],
  ...over,
});

export const roadTariff = (lines: RateLineWire[], over: Partial<TariffWire> = {}): TariffWire => ({
  id: "TR", tenant_id: "linkport", version: "2026-11-road-v1", source: { kind: "test", ref: "road" }, valid_from: "2026-11-01", valid_to: "2026-12-31",
  port_groups: {}, zone_tables: ROAD_ZONES, lines, ...over,
});

export const roadCtx = (over: Partial<PricingContext> = {}): PricingContext => ({
  as_of: "2026-11-27", quote_currency: "EUR", max_options: 3, quote_validity_days: 14, fx: null, margin_rules: [], port_groups: {}, ...over,
});

export const pallet = (qty: number, l: string, w: string, h: string, kg: string | null, stackable: boolean | null): Piece => ({
  qty, length: { value: l, unit: "cm" }, width: { value: w, unit: "cm" }, height: { value: h, unit: "cm" }, weight_each: kg ? { value: kg, unit: "kg" } : null, stackable,
});
export const roadCargo = (pieces: Piece[], over: Partial<Cargo> = {}): Cargo => ({
  containers: [], pieces, stated_total_weight: null, stated_total_volume: null, commodity: null, dangerous_goods: null, temperature_controlled: null, ...over,
});
/** A shipment with no pieces: a stated weight and a small stated volume (0.1 m³), so actual weight decides. */
export const statedKg = (kg: string): Cargo => roadCargo([], { stated_total_weight: { value: kg, unit: "kg" }, stated_total_volume: { value: "0.1", unit: "cbm" } });
/** W1's cargo: 2 non-stackable Europallets 120 × 80 × 180 cm, 400 kg each. */
export const W1_CARGO = roadCargo([pallet(2, "120", "80", "180", "400", false)]);

export const roadInput = (cargo: Cargo, mode: "LTL" | "FTL" = "LTL", origin = "NL-5928", destination = "DE-60311"): PriceInput => ({
  mode, origin, destination, cargo: normalizeCargo(cargo), ready_date: null,
});
