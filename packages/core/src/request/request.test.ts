import { describe, it, expect } from "vitest";
import { ExtractionFieldSchema, RequestFieldSchema, ShipmentRequestSchema, type ShipmentRequest, type Piece } from "./schema.js";
import { normalizeCargo, CONFLICT_TOLERANCE } from "./normalize.js";
import { Dec } from "../money/dec.js";

const base: ShipmentRequest = {
  mode: "LCL",
  service: "PORT_TO_PORT",
  origin: { raw: "Shanghai", unlocode: "CNSHA", iata: null, country: "CN", postcode: null },
  destination: { raw: "Rotterdam", unlocode: "NLRTM", iata: null, country: "NL", postcode: null },
  cargo: {
    containers: [],
    pieces: [],
    stated_total_weight: null,
    stated_total_volume: null,
    commodity: "machine parts",
    dangerous_goods: null,
    temperature_controlled: null,
  },
  incoterm: "FOB",
  ready_date: "2026-11-10",
  requester_name: "Lena",
  requester_company: "Acme",
  field_confidence: [],
  overall_confidence: 0.9,
  injection_detected: false,
  model_notes: { missing: [], conflicting: [] },
};
const piece = (over: Record<string, unknown> = {}): Piece => ({
  qty: 3,
  length: { value: "120", unit: "cm" },
  width: { value: "80", unit: "cm" },
  height: { value: "150", unit: "cm" },
  weight_each: { value: "400", unit: "kg" },
  stackable: false,
  ...over,
}) as Piece;

describe("request v2 schema — exact transport, hard limits, positive measures", () => {
  it("accepts a well-formed request", () => {
    expect(ShipmentRequestSchema.safeParse(base).success).toBe(true);
  });
  it("rejects JSON numbers for measurements (decimal strings only)", () => {
    const bad = { ...base, cargo: { ...base.cargo, pieces: [piece({ length: { value: 120, unit: "cm" } })] } };
    expect(ShipmentRequestSchema.safeParse(bad).success).toBe(false);
  });
  it("rejects zero/negative measurements and unknown units", () => {
    for (const p of [piece({ height: { value: "0", unit: "cm" } }), piece({ height: { value: "-1", unit: "cm" } }), piece({ height: { value: "1", unit: "yd" } })]) {
      expect(ShipmentRequestSchema.safeParse({ ...base, cargo: { ...base.cargo, pieces: [p] } }).success).toBe(false);
    }
  });
  it("enforces collection limits (≤ 500 piece lines, ≤ 50 container lines)", () => {
    const many = Array.from({ length: 501 }, () => piece());
    expect(ShipmentRequestSchema.safeParse({ ...base, cargo: { ...base.cargo, pieces: many } }).success).toBe(false);
  });
});

describe("cargo normalisation — code does every conversion, exactly", () => {
  it("derives total weight and volume from pieces (3 × 120×80×150 cm, 400 kg each)", () => {
    const n = normalizeCargo({ ...base.cargo, pieces: [piece()] });
    expect(n.weight_kg?.toString()).toBe("1200");
    expect(n.volume_cbm?.toString()).toBe("4.32");
    expect(n.conflicts).toEqual([]);
  });
  it("converts imperial units with exact constants (1 lb = 0.45359237 kg, 1 in = 2.54 cm)", () => {
    const n = normalizeCargo({
      ...base.cargo,
      pieces: [piece({ qty: 1, length: { value: "48", unit: "in" }, width: { value: "40", unit: "in" }, height: { value: "50", unit: "in" }, weight_each: { value: "1000", unit: "lb" } })],
    });
    // exact: 453.59237 kg and 1,573,158.144 cm³ (verified with Python Decimal) → canonical 3 dp / 6 dp
    expect(n.weight_kg?.toString()).toBe("453.592");
    expect(n.volume_cbm?.toString()).toBe("1.573158");
  });
  it("keeps the as-stated facts air needs: inch dimensions, the exact gross and the stated volume unit (P1b air T2)", () => {
    const inch = { length: { value: "63.875", unit: "in" }, width: { value: "5", unit: "ft" }, height: { value: "55.375", unit: "in" } };
    const n = normalizeCargo({ ...base.cargo, pieces: [piece({ qty: 1, ...inch, weight_each: null }), piece({ qty: 1, weight_each: null })], stated_total_weight: { value: "220.4623", unit: "lb" }, stated_total_volume: { value: "100", unit: "cft" } });
    expect(n.pieces.map((p) => p.inches && [p.inches.length, p.inches.width, p.inches.height].map(String))).toEqual([["63.875", "60", "55.375"], null]);
    expect(n.weight_kg?.toString()).toBe("100");
    expect(n.weight_kg_exact?.toString()).toBe("100.000017152651");
    expect(n.stated_volume).toEqual({ value: Dec.parse("100"), unit: "cft" });
    const derived = normalizeCargo({ ...base.cargo, pieces: [piece({ qty: 1, weight_each: { value: "100", unit: "lb" } })] });
    expect(derived.weight_kg_exact?.toString()).toBe("45.359237");
    expect(normalizeCargo(base.cargo).weight_kg_exact).toBeNull();
  });
  it("maps container text to ISO types in code (the model never picks codes)", () => {
    const n = normalizeCargo({ ...base.cargo, containers: [{ type_raw: "40' HQ", qty: 2 }, { type_raw: "box", qty: 1 }] });
    expect(n.containers).toEqual([{ raw: "40' HQ", iso: "45G1", qty: 2 }, { raw: "box", iso: null, qty: 1 }]);
  });
  it("uses stated totals when there are no pieces", () => {
    const n = normalizeCargo({ ...base.cargo, stated_total_weight: { value: "1.2", unit: "t" }, stated_total_volume: { value: "3.5", unit: "cbm" } });
    expect(n.weight_kg?.toString()).toBe("1200");
    expect(n.volume_cbm?.toString()).toBe("3.5");
  });
  it(`flags a stated total that differs from the derived one by more than ${CONFLICT_TOLERANCE.toString()}`, () => {
    const n = normalizeCargo({ ...base.cargo, pieces: [piece()], stated_total_weight: { value: "1500", unit: "kg" } });
    expect(n.conflicts).toEqual(["weight"]);
    const ok = normalizeCargo({ ...base.cargo, pieces: [piece()], stated_total_weight: { value: "1210", unit: "kg" } });
    expect(ok.conflicts).toEqual([]);
  });
  it("a piece without weight leaves derived weight unknown (not zero)", () => {
    const n = normalizeCargo({ ...base.cargo, pieces: [piece({ weight_each: null })] });
    expect(n.weight_kg).toBeNull();
  });
});

describe("Codex review (core 1–4) — request hardening", () => {
  it("#10 extraction objects are strict (unknown keys rejected); units are a closed list", () => {
    const extra = { ...base, cargo: { ...base.cargo, pieces: [{ ...piece(), legacy_length: 12 }] } };
    expect(ShipmentRequestSchema.safeParse(extra).success).toBe(false);
    // 'mm' was added after the pricing review (EU pallets are written in mm); unknown units stay rejected.
    const yd = { ...base, cargo: { ...base.cargo, pieces: [piece({ length: { value: "1", unit: "yd" } })] } };
    expect(ShipmentRequestSchema.safeParse(yd).success).toBe(false);
  });
  it("#8 ready_date must be a real calendar date", () => {
    expect(ShipmentRequestSchema.safeParse({ ...base, ready_date: "2026-02-31" }).success).toBe(false);
  });
  it("#4 normalised totals use canonical scales: weight 3 dp, volume 6 dp", () => {
    const n = normalizeCargo({
      ...base.cargo,
      pieces: [piece({ qty: 1, length: { value: "48", unit: "in" }, width: { value: "40", unit: "in" }, height: { value: "50", unit: "in" }, weight_each: { value: "1000", unit: "lb" } })],
    });
    expect(n.weight_kg?.toString()).toBe("453.592");
    expect(n.volume_cbm?.toString()).toBe("1.573158");
  });
});

describe("P1a close-out A1/A2 — weighed pieces are a lower bound; zero totals are not stated", () => {
  const cube = (qty: number, kg: string | null) =>
    piece({ qty, length: { value: "50", unit: "cm" }, width: { value: "50", unit: "cm" }, height: { value: "50", unit: "cm" }, weight_each: kg ? { value: kg, unit: "kg" } : null });
  const partlyWeighed = [cube(2, "2000"), cube(1, null)];
  it("a stated total below the weighed pieces' sum (4000 kg) beyond tolerance conflicts", () => {
    const n = normalizeCargo({ ...base.cargo, pieces: partlyWeighed, stated_total_weight: { value: "600", unit: "kg" } });
    expect(n.conflicts).toEqual(["weight"]);
  });
  it("a stated total within tolerance below the lower bound is not a conflict (4000 − 3950 ≤ 2% × 3950)", () => {
    const n = normalizeCargo({ ...base.cargo, pieces: partlyWeighed, stated_total_weight: { value: "3950", unit: "kg" } });
    expect(n.conflicts).toEqual([]);
  });
  it("a stated total above the lower bound is accepted as the weight", () => {
    const n = normalizeCargo({ ...base.cargo, pieces: partlyWeighed, stated_total_weight: { value: "4100", unit: "kg" } });
    expect(n.conflicts).toEqual([]);
    expect(n.weight_kg?.toString()).toBe("4100");
  });
  it("totals that round to 0 at the canonical scales count as not stated", () => {
    const n = normalizeCargo({ ...base.cargo, stated_total_weight: { value: "0.0004", unit: "kg" }, stated_total_volume: { value: "0.000001", unit: "cft" } });
    expect(n.weight_kg).toBeNull();
    expect(n.volume_cbm).toBeNull();
  });
});

describe("pricing review #6 — millimetres", () => {
  it("1200 × 800 × 1500 mm is 1.44 m³", () => {
    const mm = (v: string) => ({ value: v, unit: "mm" as const });
    const n = normalizeCargo({ containers: [], pieces: [{ qty: 1, length: mm("1200"), width: mm("800"), height: mm("1500"), weight_each: null, stackable: null }], stated_total_weight: null, stated_total_volume: null, commodity: null, dangerous_goods: null, temperature_controlled: null });
    expect(n.volume_cbm?.toString()).toBe("1.44");
  });
});

describe("review R1 — a derived total of 0 does not hide a stated total", () => {
  it("a 1 mm³ piece + stated 2 m³ → a volume conflict, and the stated volume stays the effective value", () => {
    const mm = (v: string) => ({ value: v, unit: "mm" as const });
    const n = normalizeCargo({ ...base.cargo, containers: [], pieces: [piece({ qty: 1, length: mm("1"), width: mm("1"), height: mm("1") })], stated_total_volume: { value: "2", unit: "cbm" } });
    expect(n.conflicts).toContain("volume");
    expect(n.volume_cbm?.toString()).toBe("2");
  });
});

describe("request fields — 'stackable' can be asked for, but is not a field the model rates (P1b road R3)", () => {
  it("RequestFieldSchema (what a clarification can ask for) includes stackable", () => {
    expect(RequestFieldSchema.options).toContain("stackable");
  });
  it("the extraction's field_confidence keeps the model's ten fields, so the extraction schema is unchanged", () => {
    expect(ExtractionFieldSchema.options).toEqual(["origin", "destination", "mode", "service", "containers", "pieces", "weight", "volume", "incoterm", "ready_date"]);
    expect(RequestFieldSchema.options).toEqual([...ExtractionFieldSchema.options, "stackable"]);
    const r = ShipmentRequestSchema.safeParse({ ...base, field_confidence: [{ field: "stackable", confidence: 0.4 }] });
    expect(r.success).toBe(false);
  });
});
