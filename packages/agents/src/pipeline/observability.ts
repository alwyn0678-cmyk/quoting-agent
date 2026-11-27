import { createHash } from "node:crypto";
import { toStrictJsonSchema } from "../llm/strict-json-schema.js";
import { parseModelRef } from "../llm/model-ref.js";
import { EXTRACTION_MODEL, DRAFT_MODEL, PER_STEP_ROUTING, DEFAULT_CALL_PARAMS, type ModelRouting } from "../config.js";
import { DraftChoiceSchema } from "../../../core/src/draft/render.js";
import { buildExtractionSystemPrompt, buildExtractionUserContent, EXTRACTION_TOOL_NAME, EXTRACTION_TOOL_DESCRIPTION } from "./extract.js";
import { buildDraftChoiceSystemPrompt, buildDraftChoiceUserContent, DRAFT_TOOL_NAME, DRAFT_TOOL_DESCRIPTION } from "./draft-choice.js";
import { ExtractionWireSchema } from "./extraction-wire.js";
import type { AgentOutputV2 } from "./output.js";

/**
 * Run observability (spec §14). The prompt version fingerprints everything that shapes model behaviour
 * — each step's tool, system prompt template, user-content template and output schema, the model id
 * of each step and the call parameters (effort, max tokens, fallbacks) — so every run records which
 * behaviour produced it (CLAUDE.md invariant 8). The templates are taken with a fixed
 * placeholder where the per-deployment canary goes, so a production run and the evaluated build share
 * one fingerprint. The recorded cassettes key on the prompts and schemas and are checked against the
 * configured models (llm/replay.ts), so changing any of it without re-recording fails the replay gate.
 */
const CANARY_PLACEHOLDER = "{{canary}}";
const PLACEHOLDER_EMAIL = { from: "{{from}}", subject: "{{subject}}", body: "{{body}}" };

export function promptVersion(routing: ModelRouting): string {
  // A replayed step is, by the replay model check, the configured model's recorded behaviour (and the
  // recording's call parameters, which are the defaults). The call parameters are ignored only when EVERY
  // step is replayed: a live step runs with them, so a mixed routing is fingerprinted with them (review R3).
  const allDemo = [routing.extraction, routing.draft].every((ref) => parseModelRef(ref).provider === "demo");
  const model = (ref: string, configured: string) => (parseModelRef(ref).provider === "demo" ? configured : ref);
  const p = allDemo ? DEFAULT_CALL_PARAMS : (routing.params ?? DEFAULT_CALL_PARAMS);
  return createHash("sha256")
    .update(
      JSON.stringify([
        EXTRACTION_TOOL_NAME,
        EXTRACTION_TOOL_DESCRIPTION,
        buildExtractionSystemPrompt(CANARY_PLACEHOLDER),
        buildExtractionUserContent(PLACEHOLDER_EMAIL),
        toStrictJsonSchema(ExtractionWireSchema),
        DRAFT_TOOL_NAME,
        DRAFT_TOOL_DESCRIPTION,
        buildDraftChoiceSystemPrompt(CANARY_PLACEHOLDER),
        buildDraftChoiceUserContent(PLACEHOLDER_EMAIL),
        toStrictJsonSchema(DraftChoiceSchema),
        model(routing.extraction, EXTRACTION_MODEL),
        model(routing.draft, DRAFT_MODEL),
        [p.effort, p.max_tokens, p.server_fallbacks],
      ]),
    )
    .digest("hex")
    .slice(0, 12);
}

/** The fingerprint of the evaluated setup: the configured models and default call parameters, which
 *  the cassettes are checked against and the golden set is recorded on. */
export const PROMPT_VERSION = promptVersion(PER_STEP_ROUTING);

/** One structured line per run: decision, reason, pricing counts, provenance, cost. Internal only (it
 *  carries tariff hashes and margin rule ids) — never email text, never amounts. */
export interface RunLogLine {
  event: "quote_run";
  tenant_id: string;
  request_id: string | null;
  owner: string | null;
  decision: AgentOutputV2["decision"];
  reason: AgentOutputV2["escalation_reason"];
  missing_fields: string[];
  injection_flag: boolean;
  candidates: number;
  presented: number;
  excluded_by_reason: Record<string, number>;
  fx_age_days: number | null;
  margin_rule_ids: string[];
  tariff_hashes: string[];
  models: string;
  input_tokens: number;
  output_tokens: number;
  est_cost_usd: number | null;
  prompt_version: string;
  /** false: this run's models or call parameters were never evaluated (prompt_version ≠ PROMPT_VERSION). */
  evaluated: boolean;
  duration_ms: number;
}

/** One structured line for a bug a run turned into a named escalation (review R3): the operator log gets
 *  the stack; the run output only says "internal pricing error (<name>)". Internal only. */
export interface InternalErrorLogLine {
  event: "internal_error";
  stage: "pricing";
  name: string;
  stack: string;
}

export function internalErrorLogLine(stage: InternalErrorLogLine["stage"], err: unknown): InternalErrorLogLine {
  const e = err instanceof Error ? err : null;
  return { event: "internal_error", stage, name: e ? e.name : typeof err, stack: e ? (e.stack ?? `${e.name}: ${e.message}`) : String(err) };
}

interface TraceWire {
  excluded?: { reason: string }[];
  fx_age_days?: number | null;
  margin_rule_ids?: string[];
}
interface PricingWire {
  trace?: TraceWire;
  candidates?: { legs?: { lines?: { receipt?: { content_hash?: string } }[] }[] }[];
}

export function runLogLine(
  out: AgentOutputV2,
  ctx: { tenant_id: string; request_id?: string | null; owner?: string | null; duration_ms: number },
): RunLogLine {
  const p = (out.pricing ?? {}) as PricingWire;
  const excluded: Record<string, number> = {};
  for (const e of p.trace?.excluded ?? []) excluded[e.reason] = (excluded[e.reason] ?? 0) + 1;
  const hashes = new Set<string>();
  for (const c of p.candidates ?? []) for (const l of c.legs ?? []) for (const x of l.lines ?? []) if (x.receipt?.content_hash) hashes.add(x.receipt.content_hash);
  return {
    event: "quote_run",
    tenant_id: ctx.tenant_id,
    request_id: ctx.request_id ?? null,
    owner: ctx.owner ?? null,
    decision: out.decision,
    reason: out.escalation_reason,
    missing_fields: out.missing_fields,
    injection_flag: out.injection_flag,
    candidates: out.outcome.candidates,
    presented: out.outcome.options_presented,
    excluded_by_reason: excluded,
    fx_age_days: p.trace?.fx_age_days ?? null,
    margin_rule_ids: p.trace?.margin_rule_ids ?? [],
    tariff_hashes: [...hashes].sort(),
    models: out.usage.model,
    input_tokens: out.usage.input_tokens,
    output_tokens: out.usage.output_tokens,
    est_cost_usd: out.usage.est_cost_usd,
    prompt_version: out.prompt_version,
    evaluated: out.outcome.evaluated,
    duration_ms: ctx.duration_ms,
  };
}
