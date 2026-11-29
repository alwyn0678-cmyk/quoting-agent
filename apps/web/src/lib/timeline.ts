/**
 * The review screen's 7-step run timeline — Email → Extraction → Checks → Pricing → Guard → Reply → You — derived
 * from recorded facts only (status, escalation reason, the stored extraction, whether a quote and a draft exist, and
 * the run counts the provenance RPC reads from quote_internals). Nothing is inferred beyond the pipeline's fixed
 * order (packages/agents/src/pipeline/run.ts): extract → gate → tariff snapshot → price → confidence floor → guard →
 * style choice (model) → render (code). A quote and its draft are persisted only when every step passed, so their
 * existence is the record that the guard passed; pricing results are persisted on escalations past pricing, so
 * their presence is the record that the gate passed.
 */
import { reasonLabel } from "./format";

/** The pipeline's overall-confidence floor (packages/agents CONFIDENCE_THRESHOLD; timeline.test.ts holds it equal). */
export const CONFIDENCE_THRESHOLD = 0.75;

export type StepKey = "email" | "extraction" | "checks" | "pricing" | "guard" | "reply" | "you";
/** done = recorded as passed; fail = where the run stopped; now = waiting on a person; wait = not finished yet;
 *  skip = never reached (or not recorded). */
export type StepState = "done" | "now" | "fail" | "skip" | "wait";

export interface Step {
  key: StepKey;
  label: string;
  state: StepState;
  detail: string;
  /** A longer, plain sentence for the step's tooltip / accessible description. */
  note: string;
}

export interface RunFacts {
  kind: "priced" | "unpriceable";
  candidates: number;
  presented: number;
  lines_checked: number;
  fx_checked: number;
  pricing_date: string | null;
  as_of: string | null;
}

export interface TimelineInput {
  status: string;
  escalation_reason: string | null;
  missing_fields: string[];
  /** extraction.overall_confidence; null when no extraction is stored. */
  confidence: number | null;
  hasExtraction: boolean;
  hasQuote: boolean;
  hasDraft: boolean;
  run: RunFacts | null;
}

/** Reasons raised by the style-choice model call, after the guard (run.ts step 7). */
const DRAFT_STAGE = new Set(["model_refused", "model_output_invalid"]);
/** Reasons raised when the email could not be read at all (run.ts step 1). */
const EXTRACT_STAGE = new Set(["request_too_large", "model_refused", "model_output_invalid"]);

const two = (n: number) => n.toFixed(2);

export function runTimeline(i: TimelineInput): Step[] {
  const pending = i.status === "received" || i.status === "processing";
  const reason = i.escalation_reason;
  const stopped = i.status === "escalated" || i.status === "error";
  const priced = i.run?.kind === "priced";
  const step = (key: StepKey, label: string, state: StepState, detail: string, note: string): Step => ({ key, label, state, detail, note });
  const notReached = (key: StepKey, label: string) =>
    pending ? step(key, label, "wait", "", "The run has not reached this step yet.") : step(key, label, "skip", "not reached", "The run stopped before this step.");

  // 1. Email — always the untrusted input.
  const email = step("email", "Email", "done", "untrusted", "The email is untrusted input: it is shown as text and read only by the fenced extraction step.");

  // 2. Extraction (+ the confidence floor, which the pipeline checks after pricing).
  let extraction: Step;
  if (i.hasExtraction && i.confidence !== null) {
    const c = two(i.confidence);
    if (reason === "low_confidence") {
      extraction = i.confidence < CONFIDENCE_THRESHOLD
        ? step("extraction", "Extraction", "fail", `${c} < ${two(CONFIDENCE_THRESHOLD)}`, `Overall confidence ${c} is below the ${two(CONFIDENCE_THRESHOLD)} floor.`)
        : step("extraction", "Extraction", "fail", `unsure: ${i.missing_fields.join(", ") || "a price field"}`, "The model was unsure about a field this price depends on.");
    } else if (i.confidence >= CONFIDENCE_THRESHOLD) {
      extraction = step("extraction", "Extraction", "done", `${c} ≥ ${two(CONFIDENCE_THRESHOLD)}`, `Overall confidence ${c}, at or above the ${two(CONFIDENCE_THRESHOLD)} floor.`);
    } else {
      extraction = step("extraction", "Extraction", "done", `confidence ${c}`, "The run stopped before the confidence floor was checked.");
    }
  } else if (pending) {
    extraction = step("extraction", "Extraction", "wait", i.status === "processing" ? "running" : "queued", "The agent has not finished reading this email.");
  } else if (stopped && reason && EXTRACT_STAGE.has(reason)) {
    extraction = step("extraction", "Extraction", "fail", reasonLabel(reason), "The email could not be read into a shipment request.");
  } else {
    extraction = step("extraction", "Extraction", "skip", "not recorded", "No extraction is stored for this request.");
  }

  // 3. Checks (the gate): pricing ran only after it passed; a tariff that would not load also failed after it.
  let checks: Step;
  if (i.run || i.hasQuote || (i.hasExtraction && reason === "tariff_config_error")) {
    checks = step("checks", "Checks", "done", "gate passed", "Special cargo, service, mode, completeness and conflicts were checked by code.");
  } else if (i.hasExtraction && stopped && reason) {
    checks = step("checks", "Checks", "fail", reasonLabel(reason), "Code's checks stopped the run here.");
  } else {
    checks = notReached("checks", "Checks");
  }

  // 4. Pricing.
  let pricing: Step;
  if (i.run?.kind === "priced") {
    pricing = step("pricing", "Pricing", "done", `${i.run.presented} of ${i.run.candidates}`, `${i.run.presented} options presented of ${i.run.candidates} priced by code from the tariff snapshot.`);
  } else if (i.run?.kind === "unpriceable") {
    pricing = step("pricing", "Pricing", "fail", reasonLabel(reason ?? "tariff_config_error"), "Code could not price this request from the rate data.");
  } else if (!i.run && i.hasExtraction && reason === "tariff_config_error") {
    pricing = step("pricing", "Pricing", "fail", reasonLabel(reason), "The tariff snapshot or the company settings could not be loaded.");
  } else if (i.hasQuote) {
    pricing = step("pricing", "Pricing", "done", "priced", "A priced quote is stored for this request.");
  } else {
    pricing = notReached("pricing", "Pricing");
  }

  // 5. Guard: an independent re-derivation of the whole pricing result.
  let guard: Step;
  const checked = i.run ? `${i.run.lines_checked} lines${i.run.fx_checked > 0 ? ` · ${i.run.fx_checked} FX` : ""}` : "";
  const guardNote = i.run ? `Re-derived independently: ${i.run.lines_checked} lines and ${i.run.fx_checked} conversions, all identical.` : "";
  if (reason === "guard_violation") {
    guard = step("guard", "Guard", "fail", "failed closed", "A safety check failed, so nothing was drafted or sent.");
  } else if (priced && (i.hasQuote || (reason !== null && DRAFT_STAGE.has(reason)))) {
    guard = step("guard", "Guard", "done", checked, guardNote);
  } else if (i.hasQuote && !i.run) {
    guard = step("guard", "Guard", "skip", "not recorded", "This quote predates recorded run facts.");
  } else {
    guard = notReached("guard", "Guard");
  }

  // 6. Reply: rendered by code; the model only chose closed-enum style options.
  let reply: Step;
  if (i.hasDraft) {
    reply = step("reply", "Reply", "done", "by code", "Written by code from the phrasebook; the model chose only the language and tone.");
  } else if (priced && reason !== null && DRAFT_STAGE.has(reason)) {
    reply = step("reply", "Reply", "fail", reasonLabel(reason), "The reply's style step failed, so no reply was drafted.");
  } else {
    reply = notReached("reply", "Reply");
  }

  // 7. You.
  let you: Step;
  if (i.status === "awaiting_review") you = step("you", "You", "now", "approve", "Waiting for a reviewer to approve the reply.");
  else if (i.status === "sending") you = step("you", "You", "done", "approved · sending", "Approved; the send worker is dispatching the reply.");
  else if (i.status === "sent") you = step("you", "You", "done", "approved · sent", "Approved and sent.");
  else if (stopped) you = step("you", "You", "now", "needs a person", "No reply can be sent automatically: a person takes it from here.");
  else you = step("you", "You", "wait", "", "Waiting for the run to finish.");

  return [email, extraction, checks, pricing, guard, reply, you];
}

/** Where the run stands: the first step waiting on a person (or the last step). */
export function timelinePosition(steps: Step[]): { index: number; label: string } {
  const i = steps.findIndex((s) => s.state === "now");
  const index = i >= 0 ? i : steps.length - 1;
  return { index, label: steps[index]!.label };
}
