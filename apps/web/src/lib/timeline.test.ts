import { describe, it, expect } from "vitest";
import { CONFIDENCE_THRESHOLD as PIPELINE_THRESHOLD } from "../../../../packages/agents/src/pipeline/run.js";
import { CONFIDENCE_THRESHOLD, runTimeline, timelinePosition, type TimelineInput } from "./timeline.js";

/**
 * The 7-step run timeline (Email → Extraction → Checks → Pricing → Guard → Reply → You) is derived from recorded
 * facts only: the request's status and escalation reason, its stored extraction, whether a quote and a draft exist,
 * and the counts the provenance RPC reads from quote_internals. The stage logic mirrors the pipeline's order
 * (packages/agents/src/pipeline/run.ts): extract → gate → tariff snapshot → price → confidence floor → guard →
 * style choice → render.
 */
const priced = { kind: "priced" as const, candidates: 3, presented: 3, lines_checked: 15, fx_checked: 3, pricing_date: "2026-10-21", as_of: "2026-10-21" };
const base: TimelineInput = {
  status: "awaiting_review",
  escalation_reason: null,
  missing_fields: [],
  confidence: 0.8,
  hasExtraction: true,
  hasQuote: true,
  hasDraft: true,
  run: priced,
};
const states = (i: TimelineInput) => runTimeline(i).map((s) => s.state);
const details = (i: TimelineInput) => runTimeline(i).map((s) => s.detail);

describe("run timeline — derived from recorded facts", () => {
  it("mirrors the pipeline's confidence floor", () => {
    expect(CONFIDENCE_THRESHOLD).toBe(PIPELINE_THRESHOLD);
  });

  it("a quote awaiting review (m22): every step done, you are next", () => {
    const steps = runTimeline(base);
    expect(steps.map((s) => s.label)).toEqual(["Email", "Extraction", "Checks", "Pricing", "Guard", "Reply", "You"]);
    expect(states(base)).toEqual(["done", "done", "done", "done", "done", "done", "now"]);
    expect(details(base)).toEqual(["untrusted", "0.80 ≥ 0.75", "gate passed", "3 of 3", "15 lines · 3 FX", "by code", "approve"]);
    expect(timelinePosition(steps)).toEqual({ index: 6, label: "You" });
  });

  it("approved and sending / sent: the last step is done", () => {
    expect(runTimeline({ ...base, status: "sending" })[6]).toMatchObject({ state: "done", detail: "approved · sending" });
    expect(runTimeline({ ...base, status: "sent" })[6]).toMatchObject({ state: "done", detail: "approved · sent" });
  });

  it("escalated at the gate (m16 dangerous goods): checks fail with the named reason, nothing after ran", () => {
    const i: TimelineInput = { ...base, status: "escalated", escalation_reason: "out_of_scope_cargo", hasQuote: false, hasDraft: false, run: null };
    expect(states(i)).toEqual(["done", "done", "fail", "skip", "skip", "skip", "now"]);
    expect(details(i)[2]).toBe("Cargo type not handled");
    expect(details(i)[6]).toBe("needs a person");
  });

  it("unpriceable: the gate passed, pricing failed with its reason", () => {
    const i: TimelineInput = { ...base, status: "escalated", escalation_reason: "out_of_scope_lane", hasQuote: false, hasDraft: false, run: { ...priced, kind: "unpriceable", presented: 0, candidates: 0, lines_checked: 0, fx_checked: 0 } };
    expect(states(i)).toEqual(["done", "done", "done", "fail", "skip", "skip", "now"]);
    expect(details(i)[3]).toBe("Lane not in the rate card");
  });

  it("a tariff that would not load: the gate passed (it ran first), pricing failed", () => {
    const i: TimelineInput = { ...base, status: "escalated", escalation_reason: "tariff_config_error", hasQuote: false, hasDraft: false, run: null };
    expect(states(i)).toEqual(["done", "done", "done", "fail", "skip", "skip", "now"]);
  });

  it("low confidence: priced first (the floor comes after pricing), then extraction is the failed step", () => {
    const i: TimelineInput = { ...base, status: "escalated", escalation_reason: "low_confidence", confidence: 0.62, hasQuote: false, hasDraft: false };
    expect(states(i)).toEqual(["done", "fail", "done", "done", "skip", "skip", "now"]);
    expect(details(i)[1]).toBe("0.62 < 0.75");
    const field: TimelineInput = { ...i, confidence: 0.9, missing_fields: ["weight"] };
    expect(details(field)[1]).toBe("unsure: weight");
  });

  it("guard violation fails closed at the guard", () => {
    const i: TimelineInput = { ...base, status: "escalated", escalation_reason: "guard_violation", hasQuote: false, hasDraft: false };
    expect(states(i)).toEqual(["done", "done", "done", "done", "fail", "skip", "now"]);
    expect(details(i)[4]).toBe("failed closed");
  });

  it("the model refused the reply's style after pricing: the guard had passed, the reply failed", () => {
    const i: TimelineInput = { ...base, status: "escalated", escalation_reason: "model_refused", hasQuote: false, hasDraft: false };
    expect(states(i)).toEqual(["done", "done", "done", "done", "done", "fail", "now"]);
  });

  it("the model refused or could not read the email: extraction failed, nothing after ran", () => {
    for (const reason of ["model_refused", "model_output_invalid", "request_too_large"]) {
      const i: TimelineInput = { ...base, status: "escalated", escalation_reason: reason, confidence: null, hasExtraction: false, hasQuote: false, hasDraft: false, run: null };
      expect(states(i), reason).toEqual(["done", "fail", "skip", "skip", "skip", "skip", "now"]);
    }
  });

  it("a gate pass below the floor is never shown as a floor failure (the floor was not reached)", () => {
    const i: TimelineInput = { ...base, status: "escalated", escalation_reason: "missing_required_field", confidence: 0.6, hasQuote: false, hasDraft: false, run: null };
    expect(runTimeline(i)[1]).toMatchObject({ state: "done", detail: "confidence 0.60" });
  });

  it("received and processing: the run has not finished — no step claims an outcome", () => {
    const fresh: TimelineInput = { ...base, status: "received", confidence: null, hasExtraction: false, hasQuote: false, hasDraft: false, run: null };
    expect(states(fresh)).toEqual(["done", "wait", "wait", "wait", "wait", "wait", "wait"]);
    expect(details({ ...fresh, status: "processing" })[1]).toBe("running");
  });

  it("an errored run: the facts it recorded, then a person", () => {
    const i: TimelineInput = { ...base, status: "error", confidence: null, hasExtraction: false, hasQuote: false, hasDraft: false, run: null };
    expect(states(i)).toEqual(["done", "skip", "skip", "skip", "skip", "skip", "now"]);
  });

  it("a quote with no recorded run facts (a legacy v1 row) is not given a guard result", () => {
    const i: TimelineInput = { ...base, run: null };
    expect(runTimeline(i)[4]).toMatchObject({ state: "skip", detail: "not recorded" });
    expect(runTimeline(i)[3]).toMatchObject({ state: "done" });
  });
});
