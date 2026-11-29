import { describe, it, expect } from "vitest";
import { FIELD_CONFIDENCE_FLOOR as PIPELINE_FLOOR } from "../../../../packages/agents/src/pipeline/run.js";
import { FIELD_CONFIDENCE_FLOOR, dayMonthYear, extractionView, splitMoney, stamp } from "./fields.js";

const M22 = {
  mode: "FCL", service: "PORT_TO_PORT",
  origin: { raw: "Shanghai", unlocode: "CNSHA", iata: null, country: "CN", postcode: null },
  destination: { raw: "Rotterdam", unlocode: "NLRTM", iata: null, country: "NL", postcode: null },
  cargo: { containers: [{ type_raw: "40HC", qty: 1 }], pieces: [], stated_total_weight: null, stated_total_volume: null, commodity: "textiel (textiles)", dangerous_goods: null, temperature_controlled: null },
  incoterm: "FOB", ready_date: null, requester_name: null, requester_company: null,
  field_confidence: [{ field: "ready_date", confidence: 0.3 }, { field: "weight", confidence: 0.3 }],
  overall_confidence: 0.8, injection_detected: true, model_notes: { missing: [], conflicting: [] },
};

describe("review screen — the extracted fields, as stored", () => {
  it("mirrors the pipeline's per-field floor", () => {
    expect(FIELD_CONFIDENCE_FLOOR).toBe(PIPELINE_FLOOR);
  });

  it("m22: mode, origin, destination, containers, incoterm, commodity; ready date and weight not stated", () => {
    const v = extractionView(M22)!;
    expect(v.rows.map((r) => [r.label, r.value, r.code ?? null, r.brush])).toEqual([
      ["Mode", "FCL · Port to port", null, null],
      ["Origin", "Shanghai", "CNSHA", "origin"],
      ["Destination", "Rotterdam", "NLRTM", "destination"],
      ["Containers", "1 × 40HC", null, "container-0"],
      ["Incoterm", "FOB", null, "incoterm"],
      ["Commodity", "textiel (textiles)", null, "commodity"],
    ]);
    expect(v.notStated).toEqual(["Ready date", "Weight"]);
    expect(v.confidence).toBe(0.8);
  });

  it("a reported per-field confidence is shown on its row, flagged below the floor", () => {
    const v = extractionView({ ...M22, field_confidence: [{ field: "origin", confidence: 0.42 }, { field: "incoterm", confidence: 0.9 }] })!;
    expect(v.rows.find((r) => r.label === "Origin")!.fieldConfidence).toEqual({ value: 0.42, low: true });
    expect(v.rows.find((r) => r.label === "Incoterm")!.fieldConfidence).toEqual({ value: 0.9, low: false });
    expect(v.rows.find((r) => r.label === "Mode")!.fieldConfidence).toBeNull();
  });

  it("air and road: airport codes, pieces, weight and volume as written; special cargo is called out", () => {
    const v = extractionView({
      ...M22, mode: "AIR", service: "UNKNOWN",
      origin: { raw: "Amsterdam", unlocode: null, iata: "AMS", country: "NL", postcode: null },
      cargo: { ...M22.cargo, containers: [], pieces: [{ qty: 2 }, { qty: 3 }], stated_total_weight: { value: "420", unit: "kg" }, stated_total_volume: { value: "2.5", unit: "cbm" }, dangerous_goods: true, temperature_controlled: null },
      ready_date: "2026-12-01",
    })!;
    expect(v.rows.map((r) => [r.label, r.value, r.code ?? null])).toEqual([
      ["Mode", "AIR", null],
      ["Origin", "Amsterdam", "AMS"],
      ["Destination", "Rotterdam", "NLRTM"],
      ["Pieces", "5", null],
      ["Weight", "420 kg", null],
      ["Volume", "2.5 cbm", null],
      ["Incoterm", "FOB", null],
      ["Commodity", "textiel (textiles)", null],
      ["Ready date", "1 Dec 2026", null],
      ["Dangerous goods", "Yes", null],
    ]);
    expect(v.notStated).toEqual([]);
  });

  it("untrusted jsonb: anything malformed is no view, never a crash", () => {
    expect(extractionView(null)).toBeNull();
    expect(extractionView({ mode: "FCL" })).toBeNull();
    expect(extractionView({ ...M22, overall_confidence: "0.8" })).toBeNull();
  });

  it("dates and money as the screen shows them", () => {
    expect(dayMonthYear("2026-11-04")).toBe("4 Nov 2026");
    expect(dayMonthYear("nope")).toBe("nope");
    expect(stamp("2026-11-29T07:41:09Z")).toBe("29 Nov 2026, 07:41 UTC");
    expect(splitMoney("EUR 3,638.53")).toEqual({ currency: "EUR", amount: "3,638.53" });
    expect(splitMoney("odd")).toEqual({ currency: "", amount: "odd" });
  });
});
