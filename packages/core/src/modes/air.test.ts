import { describe, it, expect } from "vitest";
import { Dec } from "../money/dec.js";
import { normalizeCargo } from "../request/normalize.js";
import type { Cargo, Piece } from "../request/schema.js";
import { modeModule } from "./modes.js";

/**
 * Air chargeable weight (P1b air T2). Every number below is a worked example of
 * docs/research/air-pricing-worked-examples.md (W1–W14), or derived with the same rules where the
 * research has no example (marked "derived").
 */

type Unit = "mm" | "cm" | "m" | "in" | "ft";
const piece = (qty: number, l: string, w: string, h: string, unit: Unit = "cm", weight?: { value: string; unit: "kg" | "lb" }): Piece => ({
  qty, length: { value: l, unit }, width: { value: w, unit }, height: { value: h, unit }, weight_each: weight ?? null, stackable: null,
});
const kgEach = (value: string) => ({ value, unit: "kg" as const });
const cargo = (pieces: Piece[], over: Partial<Cargo> = {}) =>
  normalizeCargo({ containers: [], pieces, stated_total_weight: null, stated_total_volume: null, commodity: null, dangerous_goods: null, temperature_controlled: null, ...over });
/** A stated gross so the volume examples are complete (it never wins below). */
const light = { stated_total_weight: { value: "1", unit: "kg" as const } };

const AIR = modeModule("AIR")!;
const air = (c: ReturnType<typeof cargo>, divisor?: string) => AIR.quantities(c, divisor ? { volume_divisor: Dec.parse(divisor) } : undefined).air!;
/** Weights read as the research prints them: one decimal ("594.0"). */
const kg = (d: Dec) => d.toFixedString(1);

describe("air module — registered, with the LCL completeness rule (weight + volume)", () => {
  it("is the AIR mode module", () => {
    expect(AIR.mode).toBe("AIR");
  });
  it("needs a gross weight (stated, or every piece weighed) and a volume (pieces or a stated total)", () => {
    expect(AIR.missingFields(cargo([]))).toEqual(["weight", "volume"]);
    expect(AIR.missingFields(cargo([piece(2, "40", "50", "50")]))).toEqual(["weight"]);
    expect(AIR.missingFields(cargo([piece(1, "40", "50", "50", "cm", kgEach("10")), piece(1, "40", "50", "50")]))).toEqual(["weight"]);
    expect(AIR.missingFields(cargo([], { stated_total_weight: { value: "25", unit: "kg" } }))).toEqual(["volume"]);
    expect(AIR.missingFields(cargo([piece(2, "40", "50", "50")], { stated_total_weight: { value: "25", unit: "kg" } }))).toEqual([]);
    expect(AIR.missingFields(cargo([], { stated_total_weight: { value: "25", unit: "kg" }, stated_total_volume: { value: "0.2", unit: "cbm" } }))).toEqual([]);
  });
  it("refuses to compute quantities for an incomplete request (gate first)", () => {
    expect(() => AIR.quantities(cargo([piece(2, "40", "50", "50")]))).toThrow(/gate first/);
  });
  it("exposes gross, volume and chargeable kg with the divisor applied; no sea quantities", () => {
    const q = AIR.quantities(cargo([piece(2, "40", "50", "50")], { stated_total_weight: { value: "25", unit: "kg" } }));
    expect(q).toMatchObject({ containers: {}, weight_tonnes: null, volume_cbm: null, revenue_tons: null });
    expect(q.teu.isZero()).toBe(true);
    expect(Object.keys(q.air!).sort()).toEqual(["chargeable_kg", "divisor", "divisor_unit", "gross_kg", "volume_kg"]);
  });
});

describe("volume weight — dimensions rounded in their own unit, Σ volumes ÷ divisor, truncate 3 dp, up to 0.5 kg", () => {
  it("W1 cm → kg: 162.2 × 155.6 × 141.4 → 162 × 156 × 141 = 3,563,352 cm³ ÷ 6000 = 593.892 → 594.0", () => {
    const q = air(cargo([piece(1, "162.2", "155.6", "141.4")], light));
    expect(kg(q.volume_kg)).toBe("594.0");
    expect([q.divisor.toString(), q.divisor_unit]).toEqual(["6000", "cm3/kg"]);
  });
  it("W1 in mm and in m (converted exactly to cm first) gives the same 594.0", () => {
    expect(kg(air(cargo([piece(1, "1622", "1556", "1414", "mm")], light)).volume_kg)).toBe("594.0");
    expect(kg(air(cargo([piece(1, "1.622", "1.556", "1.414", "m")], light)).volume_kg)).toBe("594.0");
  });
  it("W2 inch → kg: 63⅞ × 61¼ × 55⅜ in → 64 × 61 × 55 = 214,720 in³ ÷ 366 = 586.666 → 587.0", () => {
    const q = air(cargo([piece(1, "63.875", "61.25", "55.375", "in")], light));
    expect(kg(q.volume_kg)).toBe("587.0");
    expect([q.divisor.toString(), q.divisor_unit]).toEqual(["366", "in3/kg"]);
  });
  it.each([["11.3", "11"], ["67.7", "68"], ["78.5", "79"], ["25", "25"], ["8.1", "8"]])("W3 cm rounding: %s cm → %s cm", (dim, whole) => {
    // 100 × 60 cm = 6000 cm², so the volume weight in kg equals the rounded dimension.
    expect(kg(air(cargo([piece(1, dim, "100", "60")], light)).volume_kg)).toBe(`${whole}.0`);
  });
  it.each([["11.5", "12"], ["67.875", "68"], ["78.25", "78"], ["9.375", "9"]])("W3 inch rounding: %s in → %s in", (dim, whole) => {
    // 61 × 6 in = 366 in², so the volume weight in kg equals the rounded dimension.
    expect(kg(air(cargo([piece(1, dim, "61", "6", "in")], light)).volume_kg)).toBe(`${whole}.0`);
  });
  it("W4 multi-piece sum: 2 × (123×122×110) + 3 × (111×108×101) = 6,933,684 cm³ → 1,155.614 → 1,156.0", () => {
    const q = air(cargo([piece(2, "123", "122", "110"), piece(3, "111", "108", "101")], light));
    expect(kg(q.volume_kg)).toBe("1156.0");
  });
  it("W5 sum, not per piece: 1,528,890 + 960,399 = 2,489,289 cm³ → 414.881 → 415.0 (per piece would be 255.0 + 160.5 = 415.5)", () => {
    const a = piece(1, "123", "113", "110");
    const b = piece(1, "89", "99", "109");
    expect(kg(air(cargo([a, b], light)).volume_kg)).toBe("415.0");
    // The source's "Incorrect" case: rounding each piece first.
    const perPiece = air(cargo([a], light)).volume_kg.add(air(cargo([b], light)).volume_kg);
    expect([kg(air(cargo([a], light)).volume_kg), kg(air(cargo([b], light)).volume_kg), kg(perPiece)]).toEqual(["255.0", "160.5", "415.5"]);
  });
  it("W8 irregular shapes: drum Ø 137.6 × 98.3 → 138 × 138 × 98 → 311.052 → 311.5; pallet 110 × 70 × 85 → 109.083 → 109.5", () => {
    expect(kg(air(cargo([piece(1, "137.6", "137.6", "98.3")], light)).volume_kg)).toBe("311.5");
    expect(kg(air(cargo([piece(1, "110", "70", "85")], light)).volume_kg)).toBe("109.5");
  });
  it("W14 truncation edge: 600,002 cm³ ÷ 6000 = 100.000333 → 100.000 → 100.0 (a ceiling on the exact value would be 100.5)", () => {
    expect(kg(air(cargo([piece(1, "26", "47", "491")], light)).volume_kg)).toBe("100.0");
  });
  it("mixed cm and inch pieces: inches are converted exactly to cm first (derived)", () => {
    // 100 × 100 × 60 cm = 600,000 + 20 in = 50.8 cm → 51³ = 132,651 → 732,651 cm³ ÷ 6000 = 122.108 → 122.5
    const q = air(cargo([piece(1, "100", "100", "60"), piece(1, "20", "20", "20", "in")], light));
    expect(kg(q.volume_kg)).toBe("122.5");
    expect(q.divisor_unit).toBe("cm3/kg");
  });
  it("feet are imperial: converted exactly to inches, rounded to whole inches, ÷ 366 (derived)", () => {
    // 4 ft = 48 in → 48³ = 110,592 in³ ÷ 366 = 302.163 → 302.5
    const q = air(cargo([piece(1, "4", "4", "4", "ft")], light));
    expect([kg(q.volume_kg), q.divisor_unit]).toEqual(["302.5", "in3/kg"]);
  });
});

describe("the divisor is the tariff line's (seam: quantities take it; default 6000 cm³/kg)", () => {
  it("W1 dims with a 5000 cm³/kg line: 3,563,352 ÷ 5000 = 712.670 → 713.0 (derived)", () => {
    const q = air(cargo([piece(1, "162.2", "155.6", "141.4")], light), "5000");
    expect([kg(q.volume_kg), q.divisor.toString(), q.divisor_unit]).toEqual(["713.0", "5000", "cm3/kg"]);
  });
  it("inch pieces on a non-6000 line have no published inch divisor: converted exactly to cm (derived)", () => {
    // W2 dims → 162.2425 × 155.575 × 140.6525 cm → 162 × 156 × 141 = 3,563,352 cm³ ÷ 5000 → 713.0
    const q = air(cargo([piece(1, "63.875", "61.25", "55.375", "in")], light), "5000");
    expect([kg(q.volume_kg), q.divisor.toString(), q.divisor_unit]).toEqual(["713.0", "5000", "cm3/kg"]);
  });
  it("an explicit 6000 line behaves like the default", () => {
    expect(air(cargo([piece(1, "63.875", "61.25", "55.375", "in")], light), "6000")).toEqual(air(cargo([piece(1, "63.875", "61.25", "55.375", "in")], light)));
  });
});

describe("stated total volume only (no pieces): m³ × 10⁶ ÷ divisor, or cft × 1728 ÷ 366, same truncate + ceiling", () => {
  it("W12's 1,757,460 cm³ stated as 1.75746 m³ → 292.910 → 293.0", () => {
    const q = air(cargo([], { ...light, stated_total_volume: { value: "1.75746", unit: "cbm" } }));
    expect([kg(q.volume_kg), q.divisor_unit]).toEqual(["293.0", "cm3/kg"]);
  });
  it("W6's 0.86 m³ stated → 143.333 → 143.5 (derived; the measured dims gave 144.0)", () => {
    expect(kg(air(cargo([], { ...light, stated_total_volume: { value: "0.86", unit: "cbm" } })).volume_kg)).toBe("143.5");
  });
  it("100 cft → 172,800 in³ ÷ 366 = 472.131 → 472.5 (derived; via m³ ÷ 6000 it would be 472.0)", () => {
    const q = air(cargo([], { ...light, stated_total_volume: { value: "100", unit: "cft" } }));
    expect([kg(q.volume_kg), q.divisor.toString(), q.divisor_unit]).toEqual(["472.5", "366", "in3/kg"]);
  });
  it("cft on a non-6000 line: converted exactly to cm³ (100 cft = 2,831,684.6592 cm³ ÷ 5000 = 566.336 → 566.5, derived)", () => {
    const q = air(cargo([], { ...light, stated_total_volume: { value: "100", unit: "cft" } }), "5000");
    expect([kg(q.volume_kg), q.divisor_unit]).toEqual(["566.5", "cm3/kg"]);
  });
});

describe("gross weight — Σ actual (lb converted exactly) → up to the next 0.5 kg", () => {
  it.each([["25.665", "26.0"], ["36.5", "36.5"], ["88.358", "88.5"], ["3.1", "3.5"], ["23.5", "23.5"], ["24.51", "25.0"], ["8.7", "9.0"]])(
    "W3 kg rounding: %s kg → %s kg", (stated, rounded) => {
      expect(kg(air(cargo([piece(1, "10", "10", "10")], { stated_total_weight: { value: stated, unit: "kg" } })).gross_kg)).toBe(rounded);
    },
  );
  it("W8: 311.052 → 311.5 and 1,155.614 → 1,156.0 above 100 kg too (half-kg step at every weight)", () => {
    expect(kg(air(cargo([piece(1, "10", "10", "10")], { stated_total_weight: { value: "311.052", unit: "kg" } })).gross_kg)).toBe("311.5");
    expect(kg(air(cargo([piece(1, "10", "10", "10")], { stated_total_weight: { value: "1155.614", unit: "kg" } })).gross_kg)).toBe("1156.0");
  });
  it("lb pieces: 2 × 100 lb = 90.718474 kg → 91.0 (derived)", () => {
    expect(kg(air(cargo([piece(2, "10", "10", "10", "cm", { value: "100", unit: "lb" })])).gross_kg)).toBe("91.0");
  });
  it("lb converted exactly: 220.4623 lb = 100.0000172 kg → 100.5 (a 3-dp kg total would read 100.000 → 100.0)", () => {
    const c = cargo([piece(1, "10", "10", "10")], { stated_total_weight: { value: "220.4623", unit: "lb" } });
    expect(c.weight_kg?.toString()).toBe("100");
    expect(kg(air(c).gross_kg)).toBe("100.5");
  });
});

describe("chargeable weight = max(gross, volume), sum vs sum", () => {
  it("W6 gross wins: 165.0 kg vs 169 × 69 × 74 = 862,914 cm³ → 143.819 → 144.0 → CW 165.0", () => {
    const q = air(cargo([piece(1, "168.5", "68.6", "74.4", "cm", kgEach("165.0"))]));
    expect([kg(q.gross_kg), kg(q.volume_kg), kg(q.chargeable_kg)]).toEqual(["165.0", "144.0", "165.0"]);
  });
  it("W7 volume wins, two packages: gross 25.5 + 25.0 = 50.5; 266,560 + 49,848 = 316,408 cm³ → 52.734 → 53.0 → CW 53.0", () => {
    const q = air(cargo([piece(1, "48.6", "68.3", "79.5", "cm", kgEach("25.5")), piece(1, "66.6", "23.9", "30.6", "cm", kgEach("25.0"))]));
    expect([kg(q.gross_kg), kg(q.volume_kg), kg(q.chargeable_kg)]).toEqual(["50.5", "53.0", "53.0"]);
  });
  it("W10: 2 pcs 40 × 50 × 50 cm, 25.0 kg → 200,000 ÷ 6000 = 33.333 → 33.5 kg CW", () => {
    const q = air(cargo([piece(2, "40", "50", "50")], { stated_total_weight: { value: "25.0", unit: "kg" } }));
    expect([kg(q.gross_kg), kg(q.volume_kg), kg(q.chargeable_kg)]).toEqual(["25.0", "33.5", "33.5"]);
  });
  it("W12 steps 1–2: 2 pallets 120 × 80 × 85.3 at 118.3 kg + 1 carton 60.4 × 40.6 × 50.5 at 22.4 kg → gross 259.0, volume 293.0, CW 293.0", () => {
    const q = air(cargo([piece(2, "120", "80", "85.3", "cm", kgEach("118.3")), piece(1, "60.4", "40.6", "50.5", "cm", kgEach("22.4"))]));
    expect([kg(q.gross_kg), kg(q.volume_kg), kg(q.chargeable_kg)]).toEqual(["259.0", "293.0", "293.0"]);
  });
});
