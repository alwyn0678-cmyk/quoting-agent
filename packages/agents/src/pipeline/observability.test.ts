import { describe, it, expect, vi, afterEach } from "vitest";
import { PROMPT_VERSION, promptVersion } from "./observability.js";
import { PER_STEP_ROUTING } from "../config.js";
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
