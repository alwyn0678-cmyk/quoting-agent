/**
 * Default per-step model routing (D-07, revised D-31). Models are "provider/model-id" refs, so any
 * provider can be configured (llm/resolve.ts reads QUOTEAGENT_MODEL / _EXTRACT_MODEL / _DRAFT_MODEL).
 * The default is the strongest generally available Claude model for both steps; a cheaper drafting
 * model is a per-deployment choice that must pass the eval gate first. Changing any default is a
 * logged change that re-runs the golden set (ASSUMPTIONS.md E3). No sampling parameters are sent.
 */
export const EXTRACTION_MODEL = "anthropic/claude-opus-5-5";
export const DRAFT_MODEL = "anthropic/claude-opus-5-5";

/** How each model is called — part of the evaluated behaviour, so part of prompt_version (review R1). */
export interface CallParams {
  /** Anthropic effort level (QUOTEAGENT_EFFORT); null = the model's default. */
  effort: string | null;
  max_tokens: number;
  /** Anthropic server-side refusal fallbacks (QUOTEAGENT_ANTHROPIC_FALLBACK=1). */
  server_fallbacks: boolean;
}
export const DEFAULT_MAX_TOKENS = 16_000;
/** The call parameters the recorded cassettes and the golden set were run with. */
export const DEFAULT_CALL_PARAMS: CallParams = { effort: null, max_tokens: DEFAULT_MAX_TOKENS, server_fallbacks: false };

export interface ModelRouting {
  extraction: string;
  draft: string;
  /** Omitted means DEFAULT_CALL_PARAMS. */
  params?: CallParams;
}
export const PER_STEP_ROUTING: ModelRouting = { extraction: EXTRACTION_MODEL, draft: DRAFT_MODEL, params: DEFAULT_CALL_PARAMS };

/** The seeded legacy production tenant (Linkport); its rate cards are read per (mode, lane). */
export const LINKPORT_TENANT_ID = "11111111-1111-4111-8111-111111111111";

/**
 * Sentinel placed in system prompts: if it appears in model output, the model leaked its instructions.
 * Per deployment (QUOTEAGENT_CANARY) — the open-source default is public and only good for the demo and
 * the recorded cassettes, whose keys include the prompt. A canary that is already present in the
 * inbound email is an echo, not a leak (run.ts), so planting it cannot block a request.
 */
export const DEFAULT_CANARY = "LINKPORT-CANARY-9F3A21";
export const SYSTEM_CANARY = process.env.QUOTEAGENT_CANARY?.trim() || DEFAULT_CANARY;
