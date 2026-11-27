import type { ModelRouting } from "../packages/agents/src/config.js";
import type { LlmClient } from "../packages/agents/src/llm.js";
import type { AgentOutputV2 } from "../packages/agents/src/pipeline/output.js";
import { runAgentV2 } from "../packages/agents/src/pipeline/run.js";
import { offlineTenant } from "../packages/agents/src/pipeline/tenant.js";
import type { Fixture } from "./score.js";

/** One golden-set run (evals/run.ts): the real v2 pipeline on the fixture's own tenant and as-of date,
 *  priced on the PINNED offline data — never the CLI's --fresh-mock-world re-dating (P1a close-out D4). */
export function runFixture(fixture: Fixture, llm: { client: LlmClient; routing: ModelRouting }): Promise<AgentOutputV2> {
  const { tenant, tariffs } = offlineTenant(fixture.tenant);
  return runAgentV2(fixture.input, { llm: llm.client, routing: llm.routing, tenant, tariffs }, { asOf: fixture.as_of });
}
