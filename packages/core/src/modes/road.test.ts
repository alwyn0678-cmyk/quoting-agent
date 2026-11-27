import { describe, it, expect } from "vitest";
import { Dec } from "../money/dec.js";
import { normalizeCargo } from "../request/normalize.js";
import type { Cargo, Piece } from "../request/schema.js";
import { roadChargeableWeight, roundWeight, type RoadCwRule, type WeightStep } from "./road.js";

/**
 * Road chargeable weight (P1b road R3, design §3). Every expected number is a worked example of
 * docs/research/road-eu-pricing-worked-examples.md (W1, W3, W4, W5); shipments marked INVENTED there.
 */

const d = (s: string) => Dec.parse(s);
/** DSV-NL factors; stacks up to 200 cm (DHL-SK) under 400 cm of headroom, so W1's 180 cm pallets may stack
 *  two-high (the trailer's 260 cm headroom is tested on its own below). */
const rule = (over: Partial<RoadCwRule> = {}): RoadCwRule => ({
  volume: { kg_per_m3: d("330") }, kg_per_ldm: d("1850"), ldm_width_m: d("2.4"), rounding: [{ up_to_kg: null, step_kg: d("1") }],
  stack_max_height_cm: d("200"), stack_headroom_cm: d("400"), ...over,
});
const piece = (qty: number, l: string, w: string, h: string, kg: string | null, stackable: boolean | null): Piece => ({
  qty, length: { value: l, unit: "cm" }, width: { value: w, unit: "cm" }, height: { value: h, unit: "cm" }, weight_each: kg ? { value: kg, unit: "kg" } : null, stackable,
});
const cargo = (pieces: Piece[], over: Partial<Cargo> = {}) =>
  normalizeCargo({ containers: [], pieces, stated_total_weight: null, stated_total_volume: null, commodity: null, dangerous_goods: null, temperature_controlled: null, ...over });
function cw(c: ReturnType<typeof cargo>, r: RoadCwRule) {
  const out = roadChargeableWeight(c, r);
  if (out.kind !== "cw") throw new Error("expected a chargeable weight");
  return out.road;
}
const str = (x: Dec | null) => (x === null ? null : x.toString());

describe("W1 — greatest of three (DSV-NL 330 kg/m³, 1,850 kg/ldm)", () => {
  const w1 = cargo([piece(2, "120", "80", "180", "400", false)]);
  it("2 non-stackable Europallets: actual 800, volume 3.456 m³ → 1,140.48 kg, 0.8 ldm → 1,480 kg → CW 1,480 (LDM)", () => {
    const r = cw(w1, rule());
    expect([r.actual_kg, r.volume_m3, r.volume_kg, r.ldm, r.ldm_kg, r.chargeable_kg].map(str)).toEqual(["800", "3.456", "1140.48", "0.8", "1480", "1480"]);
    expect(r.stackability).toBe("STATED");
  });
  it("stackable pieces share floor space two-high: the same pallets stacked take 0.4 ldm → 740 kg, so volume wins → 1,141 kg", () => {
    const r = cw(cargo([piece(2, "120", "80", "180", "400", true)]), rule());
    expect([r.ldm, r.ldm_kg, r.chargeable_kg].map(str)).toEqual(["0.4", "740", "1141"]);
    // an odd count needs one more floor place: ceil(3 / 2) = 2 places
    expect(str(cw(cargo([piece(3, "120", "80", "100", "100", true)]), rule()).ldm)).toBe("0.8");
  });
});

describe("W3 — the factor is used as written (Bring 1:3.5 dm³/kg)", () => {
  const w3 = cargo([piece(1, "120", "80", "90", "220", null)]);
  it("864 dm³ ÷ 3.5 = 246.857… → 247 kg", () => {
    const r = cw(w3, rule({ volume: { dm3_per_kg: d("3.5") }, kg_per_ldm: null }));
    expect(str(r.chargeable_kg)).toBe("247");
  });
  it("NOT 248: re-expressing the divisor as 286 kg/m³ gives 0.864 × 286 = 247.104 → 248, which the divisor rule must never produce", () => {
    expect(str(cw(w3, rule({ volume: { dm3_per_kg: d("3.5") }, kg_per_ldm: null })).chargeable_kg)).not.toBe("248");
    expect(str(cw(w3, rule({ volume: { kg_per_m3: d("286") }, kg_per_ldm: null })).chargeable_kg)).toBe("248");
  });
});

describe("W4 — tiered weight rounding (DHL-NO: ≤ 1,000 kg to the next 10 kg, above to the next 100 kg)", () => {
  const steps: WeightStep[] = [{ up_to_kg: d("1000"), step_kg: d("10") }, { up_to_kg: null, step_kg: d("100") }];
  const no = (over: Partial<RoadCwRule> = {}) => rule({ volume: { kg_per_m3: d("333") }, rounding: steps, ...over });
  it("a stated 2.5 m³ alone: × 333 = 832.5 → 840 kg, and a stated volume gives no LDM term", () => {
    const r = cw(cargo([], { stated_total_weight: { value: "300", unit: "kg" }, stated_total_volume: { value: "2.5", unit: "cbm" } }), no());
    expect([r.volume_kg, r.ldm, r.ldm_kg, r.chargeable_kg].map(str)).toEqual(["832.5", null, null, "840"]);
  });
  it("actual 2,013 kg → 2,100 kg", () => {
    const r = cw(cargo([], { stated_total_weight: { value: "2013", unit: "kg" }, stated_total_volume: { value: "1", unit: "cbm" } }), no());
    expect(str(r.chargeable_kg)).toBe("2100");
  });
  it("a non-stackable pallet is one pallet place (0.4 ldm): 740 kg on 1,850 kg/ldm (Continental), 800 kg on 2,000 (Nordic)", () => {
    const pallet = cargo([piece(1, "120", "80", "170", "200", false)]);
    expect(str(cw(pallet, no()).chargeable_kg)).toBe("740");
    expect(str(cw(pallet, no({ kg_per_ldm: d("2000") })).chargeable_kg)).toBe("800");
  });
  it("the step list: the first step whose limit the weight does not exceed, rounded up to its step", () => {
    expect(["832.5", "2013", "1000", "995", "1000.001", "0.2"].map((kg) => roundWeight(d(kg), steps).toString())).toEqual(["840", "2100", "1000", "1000", "1100", "10"]);
    expect(roundWeight(d("246.857143"), [{ up_to_kg: null, step_kg: d("1") }]).toString()).toBe("247");
  });
});

describe("W5 — DE domestic 150 kg/m³, no LDM term (Kiessling)", () => {
  const kie = rule({ volume: { kg_per_m3: d("150") }, kg_per_ldm: null });
  it("0.80 × 0.60 × 1.00 m = 0.48 m³ × 150 = 72 kg: gross 60 → CW 72; gross 80 → CW 80", () => {
    expect(str(cw(cargo([piece(1, "80", "60", "100", "60", null)]), kie).chargeable_kg)).toBe("72");
    expect(str(cw(cargo([piece(1, "80", "60", "100", "80", null)]), kie).chargeable_kg)).toBe("80");
    expect(cw(cargo([piece(1, "80", "60", "100", "80", null)]), kie).stackability).toBe("NOT_USED");
  });
});

describe("stackability is never guessed (D2): unknown → both ways", () => {
  it("unknown but irrelevant: heavy pallets weigh 1,800 kg either way → quoted on 1,800 kg, recorded as unknown", () => {
    const r = roadChargeableWeight(cargo([piece(2, "120", "80", "100", "900", null)]), rule());
    expect(r.kind).toBe("cw");
    if (r.kind === "cw") expect([str(r.road.chargeable_kg), r.road.stackability]).toEqual(["1800", "UNKNOWN_SAME_BOTH_WAYS"]);
  });
  it("unknown and decisive: W1's pallets weigh 1,141 kg stacked and 1,480 kg not → the request must say", () => {
    const r = roadChargeableWeight(cargo([piece(2, "120", "80", "180", "400", null)]), rule());
    expect(r.kind).toBe("stackability_decisive");
    if (r.kind === "stackability_decisive") expect([str(r.if_stackable_kg), str(r.if_not_stackable_kg)]).toEqual(["1141", "1480"]);
  });
  it("one unknown piece among stated ones is evaluated both ways too", () => {
    const r = roadChargeableWeight(cargo([piece(1, "120", "80", "180", "400", false), piece(2, "120", "80", "180", "50", null)]), rule());
    expect(r.kind).toBe("stackability_decisive");
  });
});

describe("the stack height (review A M2): a piece taller than the line's limit is never stacked", () => {
  it("at the default 160 cm, W1's 180 cm pallets stated stackable take 0.8 ldm (not 0.4); 160 cm pallets stack", () => {
    const at160 = rule({ stack_max_height_cm: d("160") });
    expect(str(cw(cargo([piece(2, "120", "80", "180", "400", true)]), at160).ldm)).toBe("0.8");
    expect(str(cw(cargo([piece(2, "120", "80", "160", "400", true)]), at160).ldm)).toBe("0.4");
  });
});

describe("P1b road final review — two-high stacking fits under the trailer height", () => {
  const trailer = rule({ stack_max_height_cm: d("160"), stack_headroom_cm: d("260") });
  it("four 150 cm crates stated stackable are not stacked (2 × 150 cm > 260 cm): 1.6 ldm, not 0.8", () => {
    const r = cw(cargo([piece(4, "120", "80", "150", "85", true)]), trailer);
    expect([r.ldm, r.ldm_kg, r.chargeable_kg].map(str)).toEqual(["1.6", "2960", "2960"]);
  });
  it("two 130 cm pieces fit exactly (260 cm) and stack; 131 cm do not", () => {
    expect(str(cw(cargo([piece(2, "120", "80", "130", "85", true)]), trailer).ldm)).toBe("0.4");
    expect(str(cw(cargo([piece(2, "120", "80", "131", "85", true)]), trailer).ldm)).toBe("0.8");
  });
  it("a piece too tall to stack two-high is never a stackability question", () => {
    const r = roadChargeableWeight(cargo([piece(4, "120", "80", "150", "85", null)]), trailer);
    expect(r.kind === "cw" && [str(r.road.ldm), r.road.stackability]).toEqual(["1.6", "UNKNOWN_SAME_BOTH_WAYS"]);
  });
});
