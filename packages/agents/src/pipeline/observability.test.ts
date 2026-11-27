import { describe, it, expect, vi, afterEach } from "vitest";
import { PROMPT_VERSION, promptVersion, runLogLine } from "./observability.js";
import { PER_STEP_ROUTING, DEFAULT_CALL_PARAMS, DRAFT_MODEL, EXTRACTION_MODEL } from "../config.js";
import { runAgentV2 } from "./run.js";
import { offlineTenant } from "./tenant.js";
import { pipelineLlm, SAMPLE_FCL_REQUEST } from "./testing.js";

const email = { from: "maria@apex.example", subject: "Quote", body: "2x40HC Rotterdam to New York" };

describe("prompt_version fingerprints prompts + schemas + model ids (P1a close-out B3)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("changes when a configured model id changes", () => {
    expect(promptVersion(PER_STEP_ROUTING)).toBe(PROMPT_VERSION);
    expect(promptVersion({ ...PER_STEP_ROUTING, extraction: "anthropic/claude-sonnet-4-6" })).not.toBe(PROMPT_VERSION);
    expect(promptVersion({ ...PER_STEP_ROUTING, draft: "openai/gpt-5.1" })).not.toBe(PROMPT_VERSION);
  });

  it("a replayed run fingerprints as the configured models its cassettes are checked against", () => {
    expect(promptVersion({ extraction: "demo/replay", draft: "demo/replay" })).toBe(PROMPT_VERSION);
  });

  it("is identical with and without a per-deployment canary (taken before the canary is inserted)", async () => {
    vi.stubEnv("QUOTEAGENT_CANARY", "ACME-CANARY-0001");
    vi.resetModules();
    const extract = await import("./extract.js");
    const deployed = await import("./observability.js");
    expect(extract.buildExtractionSystemPrompt()).toContain("ACME-CANARY-0001"); // the deployment prompt carries it
    expect(deployed.PROMPT_VERSION).toBe(PROMPT_VERSION);
  });

  it("each run records the fingerprint of the routing it ran with", async () => {
    const { tenant, tariffs } = offlineTenant("legacy");
    const routing = { extraction: "anthropic/claude-sonnet-4-6", draft: "anthropic/claude-sonnet-4-6" };
    const out = await runAgentV2(email, { llm: pipelineLlm(SAMPLE_FCL_REQUEST), tenant, tariffs, routing }, { asOf: "2026-06-01" });
    expect(out.prompt_version).toBe(promptVersion(routing));
    expect(out.prompt_version).not.toBe(PROMPT_VERSION);
  });
});

describe("review R1 LOW 9 — the fingerprint covers how the model is called, and runs off the evaluated setup are stamped", () => {
  afterEach(() => {
    vi.doUnmock("./extract.js");
    vi.resetModules();
  });

  it("call parameters (effort, max tokens, server fallbacks) change the fingerprint", () => {
    expect(promptVersion({ ...PER_STEP_ROUTING, params: DEFAULT_CALL_PARAMS })).toBe(PROMPT_VERSION);
    expect(promptVersion({ ...PER_STEP_ROUTING, params: { ...DEFAULT_CALL_PARAMS, effort: "high" } })).not.toBe(PROMPT_VERSION);
    expect(promptVersion({ ...PER_STEP_ROUTING, params: { ...DEFAULT_CALL_PARAMS, max_tokens: 4000 } })).not.toBe(PROMPT_VERSION);
    expect(promptVersion({ ...PER_STEP_ROUTING, params: { ...DEFAULT_CALL_PARAMS, server_fallbacks: true } })).not.toBe(PROMPT_VERSION);
  });

  it("the user-content template is part of the fingerprint", async () => {
    vi.resetModules();
    vi.doMock("./extract.js", async (orig) => ({ ...(await orig<typeof import("./extract.js")>()), buildExtractionUserContent: () => "a different user template" }));
    const changed = await import("./observability.js");
    expect(changed.PROMPT_VERSION).not.toBe(PROMPT_VERSION);
  });

  const run = async (routing: Parameters<typeof promptVersion>[0]) => {
    const { tenant, tariffs } = offlineTenant("legacy");
    return runAgentV2(email, { llm: pipelineLlm(SAMPLE_FCL_REQUEST), tenant, tariffs, routing }, { asOf: "2026-06-01" });
  };

  it("a run on the evaluated models and parameters (or their replay) is stamped evaluated", async () => {
    expect((await run(PER_STEP_ROUTING)).outcome.evaluated).toBe(true);
    expect((await run({ extraction: "demo/replay", draft: "demo/replay" })).outcome.evaluated).toBe(true);
  });

  it("an env-overridden model or call parameter still runs, but is stamped unevaluated — in the outcome record and the run log line", async () => {
    const other = await run({ extraction: "openai/gpt-5.1", draft: DRAFT_MODEL });
    expect(other.decision).toBe("quote"); // never refused
    expect(other.outcome.evaluated).toBe(false);
    expect(runLogLine(other, { tenant_id: "t", duration_ms: 1 }).evaluated).toBe(false);
    expect((await run({ ...PER_STEP_ROUTING, params: { ...DEFAULT_CALL_PARAMS, effort: "low" } })).outcome.evaluated).toBe(false);
  });

  it("review R3: mixed routing — one step replayed, one live with QUOTEAGENT_EFFORT set — is stamped unevaluated", async () => {
    const effort = { ...DEFAULT_CALL_PARAMS, effort: "high" };
    for (const routing of [
      { extraction: "demo/replay", draft: DRAFT_MODEL, params: effort },
      { extraction: EXTRACTION_MODEL, draft: "demo/replay", params: effort },
    ]) {
      expect(promptVersion(routing)).not.toBe(PROMPT_VERSION);
      expect((await run(routing)).outcome.evaluated).toBe(false);
    }
    // all-replay keeps the recording's parameters whatever the env says
    expect(promptVersion({ extraction: "demo/replay", draft: "demo/replay", params: effort })).toBe(PROMPT_VERSION);
  });
});
