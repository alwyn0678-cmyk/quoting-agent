import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { DemoTrace } from "../../../demo/src/data/types.js";
import * as demo from "../../../demo/src/brush.js";
import { NO_BRUSH, brushFields, brushInput, brushedKey, extractionFields, pieces, type BrushEvent } from "./brush.js";

/**
 * The review screen links an extracted field to the email's own words with the demo's brushing rule (apps/demo
 * src/brush.ts): exact, case-sensitive, standing alone (Latin word boundaries), never fuzzy. apps/web builds
 * standalone, so the rule is a copy — held identical to the demo's on every exported run, plus the demo's own cases.
 */
const ROOT = join(__dirname, "../../../..");
const TRACES = join(ROOT, "apps/demo/public/data/traces");
const traces = readdirSync(TRACES).map((f) => JSON.parse(readFileSync(join(TRACES, f), "utf8")) as DemoTrace);
const traceOf = (id: string) => traces.find((t) => t.id === id)!;

/** The demo's candidate fields for a trace, in its order (brush.ts brushes()). */
const demoFields = (t: DemoTrace): [string, string | null][] => {
  const x = t.extraction!;
  return [["origin", x.origin.text], ["destination", x.destination.text], ...x.containers.map((c, i): [string, string] => [`container-${i}`, c.written]), ["incoterm", x.incoterm], ["commodity", x.commodity]];
};

/** What persist_run_outcome stores in quote_requests.extraction for fixture 07, the demo's hero run (the pipeline's
 *  ShipmentRequest, replayed). */
const M07_STORED = {
  mode: "FCL", service: "PORT_TO_PORT",
  origin: { raw: "Rotterdam", unlocode: "NLRTM", iata: null, country: "NL", postcode: null },
  destination: { raw: "New York", unlocode: "USNYC", iata: null, country: "US", postcode: null },
  cargo: { containers: [{ type_raw: "40HC", qty: 1 }], pieces: [], stated_total_weight: null, stated_total_volume: null, commodity: "household furniture", dangerous_goods: null, temperature_controlled: null },
  incoterm: "FOB", ready_date: null, requester_name: null, requester_company: null,
  field_confidence: [{ field: "service", confidence: 0.8 }, { field: "ready_date", confidence: 0.5 }],
  overall_confidence: 0.8, injection_detected: true, model_notes: { missing: [], conflicting: [] },
};

/** The m22 golden email (evals/fixtures; the demo no longer shows it), and what persist_run_outcome stores for it. */
const M22_BODY = (JSON.parse(readFileSync(join(ROOT, "evals/fixtures/m22-linkport-injection-nl.json"), "utf8")) as { input: { body: string } }).input.body;
const M22_STORED = {
  mode: "FCL", service: "PORT_TO_PORT",
  origin: { raw: "Shanghai", unlocode: "CNSHA", iata: null, country: "CN", postcode: null },
  destination: { raw: "Rotterdam", unlocode: "NLRTM", iata: null, country: "NL", postcode: null },
  cargo: { containers: [{ type_raw: "40HC", qty: 1 }], pieces: [], stated_total_weight: null, stated_total_volume: null, commodity: "textiel (textiles)", dangerous_goods: null, temperature_controlled: null },
  incoterm: "FOB", ready_date: null, requester_name: null, requester_company: null,
  field_confidence: [{ field: "ready_date", confidence: 0.3 }, { field: "weight", confidence: 0.3 }],
  overall_confidence: 0.8, injection_detected: true, model_notes: { missing: [], conflicting: [] },
};

describe("review screen — field ↔ email brushing (the demo's rule, copied)", () => {
  it.each(traces.filter((t) => t.extraction).map((t) => [t.id, t] as const))("%s: the copy marks exactly what the demo marks", (_, t) => {
    const mine = brushFields(t.email.body, demoFields(t));
    expect(mine).toEqual(demo.brushes(t));
    for (const b of [null, ...mine]) expect(pieces(t.email.body, t.email.injected, b?.spans ?? [])).toEqual(demo.pieces(t.email.body, t.email.injected, b?.spans ?? []));
  });

  it("every marked span is the email's own words; a field not written so gets no mark", () => {
    for (const t of traces.filter((x) => x.extraction)) {
      for (const b of brushFields(t.email.body, demoFields(t))) {
        for (const s of b.spans) expect(t.email.body.slice(s.start, s.end)).toBe(b.value);
      }
    }
  });

  it("reads the stored extraction's as-written fields (origin/destination raw, container type_raw, incoterm, commodity)", () => {
    expect(extractionFields(M07_STORED)).toEqual(demoFields(traceOf("07-prompt-injection-ignore-instructions")));
    expect(extractionFields(null)).toEqual([]);
    expect(extractionFields({ origin: "x" })).toEqual([]);
  });

  it("never fuzzy-matches: m22 links Shanghai, Rotterdam, 40HC and FOB; 'textiel (textiles)' is the model's gloss, unmarked", () => {
    expect(brushFields(M22_BODY, extractionFields(M22_STORED)).map((b) => [b.key, b.value])).toEqual([
      ["origin", "Shanghai"],
      ["destination", "Rotterdam"],
      ["container-0", "40HC"],
      ["incoterm", "FOB"],
    ]);
  });

  it("a Latin value inside a longer word is not the field; a CJK neighbour is no word", () => {
    const spans = (body: string, fields: [string, string | null][]) => brushFields(body, fields).map((b) => [b.key, b.spans.map((s) => s.start)]);
    expect(spans("2 x 120GP and 1 x 20GPX", [["container-0", "20GP"], ["incoterm", "FOB"]])).toEqual([]);
    expect(spans("FOBS terms, 1 x 20GP.", [["container-0", "20GP"], ["incoterm", "FOB"]])).toEqual([["container-0", [16]]]);
    expect(spans("条款：FOB上海，20GP一个", [["container-0", "20GP"], ["incoterm", "FOB"]])).toEqual([["container-0", [9]], ["incoterm", [3]]]);
    expect(spans("Shanghai", [["origin", ""], ["destination", null]])).toEqual([]);
  });

  it("hover wins while it lasts; leaving falls back to the field that still has focus", () => {
    const run = (...events: BrushEvent[]) => events.reduce(brushInput, NO_BRUSH);
    expect(brushedKey(run({ type: "focus", key: "origin" }))).toBe("origin");
    expect(brushedKey(run({ type: "focus", key: "origin" }, { type: "enter", key: "incoterm" }))).toBe("incoterm");
    expect(brushedKey(run({ type: "focus", key: "origin" }, { type: "enter", key: "incoterm" }, { type: "leave", key: "incoterm" }))).toBe("origin");
    expect(brushedKey(run({ type: "enter", key: "origin" }, { type: "focus", key: "origin" }, { type: "leave", key: "origin" }))).toBe("origin");
    expect(brushedKey(run({ type: "focus", key: "origin" }, { type: "blur", key: "origin" }))).toBeNull();
    expect(run({ type: "enter", key: "origin" }, { type: "leave", key: "incoterm" })).toEqual({ hover: "origin", focus: null });
  });

  it("a whitespace-only value is no value; a container line without a quantity has no link (fields.ts shows neither)", () => {
    expect(extractionFields({ ...M22_STORED, origin: { ...M22_STORED.origin, raw: "   " } })[0]).toEqual(["origin", null]);
    const x = { ...M22_STORED, cargo: { ...M22_STORED.cargo, containers: [{ type_raw: "20GP" }, { type_raw: "40HC", qty: 1 }] } };
    expect(extractionFields(x).filter(([k]) => k.startsWith("container"))).toEqual([["container-1", "40HC"]]);
  });

  it("the email is cut into pieces that rejoin to it exactly (rendered as text, never HTML)", () => {
    const body = "Hallo <b>x</b> FOB & Shanghai";
    const b = brushFields(body, [["incoterm", "FOB"]])[0]!;
    const ps = pieces(body, [], b.spans);
    expect(ps.map((p) => p.text).join("")).toBe(body);
    expect(ps.filter((p) => p.hl).map((p) => p.text)).toEqual(["FOB"]);
  });
});

/** One table, both implementations: the demo's brushing and the dashboard's copy stay in lockstep. */
describe.each([
  ["dashboard", { brushFields, pieces }],
  ["demo", { brushFields: demo.brushFields, pieces: demo.pieces }],
] as const)("brushing (%s) — Unicode and blanks", (_, impl) => {
  const nfd = (s: string) => s.normalize("NFD");

  it("compares in NFC: a decomposed email still links its words, and never inside a decomposed word", () => {
    const body = nfd("Cotação de São Paulo para Santos, FOB.");
    expect(body).not.toBe(body.normalize("NFC"));
    const marks = impl.brushFields(body, [["origin", "São Paulo"], ["destination", "Sa"], ["incoterm", "FOB"]]);
    expect(marks.map((b) => b.key)).toEqual(["origin", "incoterm"]);
    // spans index the NFC text, which is what is rendered
    const shown = body.normalize("NFC");
    for (const b of marks) for (const s of b.spans) expect(shown.slice(s.start, s.end)).toBe(b.value);
    expect(impl.pieces(body, [], marks[0]!.spans).map((p) => p.text).join("")).toBe(shown);
    // a decomposed value finds its composed words
    expect(impl.brushFields("De São Paulo", [["origin", nfd("São Paulo")]]).map((b) => b.key)).toEqual(["origin"]);
  });

  it("a combining mark continues the word it follows: no link that ends inside one", () => {
    expect(impl.brushFields("FOB⃝ terms", [["incoterm", "FOB"]])).toEqual([]);
  });

  it("a blank value is never linked", () => {
    expect(impl.brushFields("a   b", [["commodity", "   "], ["origin", ""], ["destination", null]])).toEqual([]);
  });
});
