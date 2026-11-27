import { Dec } from "../money/dec.js";
import { teuOf, type IsoType } from "../places/equipment.js";
import type { NormalizedCargo } from "../request/normalize.js";
import type { RequestField } from "../request/schema.js";
import type { TariffMode } from "../tariff/model.js";
import { AIR } from "./air.js";
import type { RoadQuantities } from "./road.js";

/**
 * Mode modules: what a mode needs to be priceable (completeness) and the chargeable quantities it
 * yields. Charge evaluation is generic over the charge basis, so a new mode adds a module, not maths.
 */

export interface Quantities {
  containers: Partial<Record<IsoType, number>>;
  teu: Dec;
  /** LCL: exact tonnes and m³ (from canonical kg 3 dp / m³ 6 dp); revenue tons = max(t, m³) rounded
   *  UP to 3 dp (ASSUMPTIONS.md H2) — the only chargeable-quantity rounding. */
  weight_tonnes: Dec | null;
  volume_cbm: Dec | null;
  revenue_tons: Dec | null;
  /** AIR only — absent for every other mode, so their quantities (and option ids) are unchanged. */
  air?: AirQuantities;
  /** LTL only: the rate line's chargeable weight (modes/road.ts). */
  road?: RoadQuantities;
}

/** Air chargeable weight (modes/air.ts): every figure in kg, on the 0.5 kg grid. */
export interface AirQuantities {
  /** Σ actual weight (exact kg) up to the next 0.5 kg. */
  gross_kg: Dec;
  /** Σ piece volumes (or the stated volume) ÷ divisor, truncated to 3 dp, up to the next 0.5 kg. */
  volume_kg: Dec;
  /** max(gross_kg, volume_kg) — shipment sum against shipment sum. */
  chargeable_kg: Dec;
  /** The divisor applied, in `divisor_unit` (366 in³/kg when every piece was measured in inches). */
  divisor: Dec;
  divisor_unit: "cm3/kg" | "in3/kg";
}

/** What a rate line contributes to the quantities. Only AIR uses it: the volume divisor is tariff data
 *  (research D1), so the engine computes air quantities per rate line with that line's divisor. */
export interface QuantityOptions {
  /** cm³ per kg; default DEFAULT_VOLUME_DIVISOR (6000). */
  volume_divisor?: Dec;
}

export interface ModeModule {
  mode: TariffMode;
  missingFields(cargo: NormalizedCargo): RequestField[];
  quantities(cargo: NormalizedCargo, opts?: QuantityOptions): Quantities;
}

const CHARGEABLE_SCALE = 3;
const KG_PER_TONNE = Dec.parse("1000");

/** Container/unit-priced modes share the same quantity rules (P1c adds mode-specific surcharges). */
const containerModule = (mode: TariffMode): ModeModule => ({
  mode,
  missingFields(cargo) {
    return cargo.containers.length === 0 || cargo.containers.some((c) => c.iso === null) ? ["containers"] : [];
  },
  quantities(cargo) {
    const containers: Partial<Record<IsoType, number>> = {};
    let teu = Dec.ZERO;
    for (const c of cargo.containers) {
      if (!c.iso) throw new Error("FCL quantities need resolved equipment (gate first)");
      containers[c.iso] = (containers[c.iso] ?? 0) + c.qty;
      teu = teu.add(Dec.fromInt(teuOf(c.iso) * c.qty));
    }
    return { containers, teu, weight_tonnes: null, volume_cbm: null, revenue_tons: null };
  },
});

const LCL: ModeModule = {
  mode: "LCL",
  missingFields(cargo) {
    const missing: RequestField[] = [];
    if (cargo.weight_kg === null) missing.push("weight");
    if (cargo.volume_cbm === null) missing.push("volume");
    return missing;
  },
  quantities(cargo) {
    if (cargo.weight_kg === null || cargo.volume_cbm === null) throw new Error("LCL quantities need weight and volume (gate first)");
    // kg → t is a division by 10^3: exact at three more decimal places.
    const tonnes = Dec.parse(Dec.divRound(cargo.weight_kg, KG_PER_TONNE, cargo.weight_kg.scale + 3, "FLOOR").toString());
    const volume = cargo.volume_cbm;
    return {
      containers: {},
      teu: Dec.ZERO,
      weight_tonnes: tonnes,
      volume_cbm: volume,
      revenue_tons: tonnes.max(volume).round(CHARGEABLE_SCALE, "CEILING"),
    };
  },
};

/**
 * Road (P1b road). Groupage needs a weight and a volume (pieces or a stated m³); its chargeable weight
 * depends on the rate line's factors, so the engine computes it per line (modes/road.ts). FTL is priced
 * per truck on its lane and needs the gross weight, to check that one truck takes it (ASSUMPTIONS.md L37).
 */
const roadModule = (mode: "LTL" | "FTL"): ModeModule => ({
  mode,
  missingFields: (cargo) => (mode === "LTL" ? LCL.missingFields(cargo) : cargo.weight_kg === null ? ["weight"] : []),
  quantities: () => ({ containers: {}, teu: Dec.ZERO, weight_tonnes: null, volume_cbm: null, revenue_tons: null }),
});

export const MODE_MODULES: Readonly<Partial<Record<string, ModeModule>>> = {
  FCL: containerModule("FCL"),
  LCL,
  BARGE: containerModule("BARGE"),
  RAIL: containerModule("RAIL"),
  AIR,
  LTL: roadModule("LTL"),
  FTL: roadModule("FTL"),
};

export function modeModule(mode: string): ModeModule | null {
  return MODE_MODULES[mode] ?? null;
}
