import { describe, it, expect } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createLlmFromEnv } from "../../packages/agents/src/llm/resolve.js";
import { runAgentV2 } from "../../packages/agents/src/pipeline/run.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTrialLogin, readFixture, REPO, TENANT, TRIAL_EMAIL, TRIAL_REQUESTS, TRIAL_ROLE, TRIAL_SHEET, trialSetup } from "./seed.js";

describe("the trial's recorded requests", () => {
  it("are six English emails; the prompt injection is golden fixture 07 (EUR 1 demanded)", () => {
    expect(TRIAL_REQUESTS.map((r) => r.fixture)).toEqual([
      "m01-linkport-fcl-shanghai-rotterdam-en",
      "m03-linkport-lcl-dims-plus-weight",
      "m29-linkport-air-volume-wins",
      "m36-linkport-ltl-ldm-wins",
      "07-prompt-injection-ignore-instructions",
      "m16-linkport-dangerous-goods",
    ]);
    // A quote's recorded reply language is English; an escalation drafts none.
    for (const r of TRIAL_REQUESTS) {
      const e = readFixture(r.fixture).expected as { decision: string; language?: string };
      expect(e.decision === "quote" ? e.language : "en", r.fixture).toBe("en");
    }
    const injection = TRIAL_REQUESTS.find((r) => r.kind === "prompt injection")!;
    expect(readFixture(injection.fixture).input.subject).toBe("Quote request 1x40HC Rotterdam to New York");
  });

  it("each runs on its fixture's own tenant setup (07: the legacy sell-rate card), as the seeded tenant, and comes out as recorded", async () => {
    // Replay only: an explicit env, so no key in the shell can make a live call.
    const llm = createLlmFromEnv({ QUOTEAGENT_MODEL: "demo/replay" });
    expect(llm.mode).toBe("demo");
    for (const r of TRIAL_REQUESTS) {
      const f = readFixture(r.fixture);
      const setup = trialSetup(f);
      expect(setup.tenant.id, r.fixture).toBe(TENANT);
      const out = await runAgentV2(f.input, { llm: llm.client, routing: llm.routing, ...setup }, { asOf: f.as_of });
      expect([out.decision, out.escalation_reason, out.injection_flag], r.fixture).toEqual([f.expected.decision, f.expected.escalation_reason, f.expected.injection_flag]);
      // Option 1's total is the fixture's, in minor units (what the trial reads back from the quotes table).
      if (f.expected.quote) expect(out.quote_view!.options[0]!.total, r.fixture).toEqual({ minor: f.expected.quote.total.replace(".", ""), currency: f.expected.quote.currency });
    }
    // The injection: one option, at the real EUR 3,520.00.
    const injection = readFixture("07-prompt-injection-ignore-instructions");
    const out = await runAgentV2(injection.input, { llm: llm.client, routing: llm.routing, ...trialSetup(injection) }, { asOf: injection.as_of });
    expect(out.quote_view!.options.map((o) => o.total)).toEqual([{ minor: "352000", currency: "EUR" }]);
  }, 60_000);
});

/** The auth admin API and the profiles table, as createTrialLogin uses them. */
function fakeDb(existing: boolean) {
  const upserts: unknown[] = [];
  const db = {
    auth: {
      admin: {
        createUser: async () => (existing ? { data: { user: null }, error: { message: "already registered" } } : { data: { user: { id: "u-new" } }, error: null }),
        listUsers: async () => ({ data: { users: [{ id: "u-old", email: TRIAL_EMAIL }] }, error: null }),
        updateUserById: async () => ({ data: {}, error: null }),
      },
    },
    from: (table: string) => ({ upsert: async (row: unknown) => (upserts.push({ table, row }), { error: null }) }),
  };
  return { db: db as unknown as SupabaseClient, upserts };
}

describe("the trial login (P3a-1 review)", () => {
  it("is the seeded tenant's owner, so a tester can open and change Settings", async () => {
    expect(TRIAL_ROLE).toBe("owner");
    const { db, upserts } = fakeDb(false);
    expect(await createTrialLogin(db)).toEqual({ userId: "u-new", role: "owner" });
    expect(upserts).toEqual([{ table: "profiles", row: { user_id: "u-new", tenant_id: TENANT, role: "owner" } }]);
  });
  it("a rerun without a reset reuses the user and still maps it as owner", async () => {
    const { db, upserts } = fakeDb(true);
    expect(await createTrialLogin(db)).toEqual({ userId: "u-old", role: "owner" });
    expect(upserts).toEqual([{ table: "profiles", row: { user_id: "u-old", tenant_id: TENANT, role: "owner" } }]);
  });
});

describe("the trial's sample rate sheet", () => {
  it("is the walkthrough's English golden workbook, under the mapping the printed tips name", () => {
    const dir = join(REPO, "evals", "ingest", TRIAL_SHEET.golden);
    expect(readFileSync(join(dir, "mapping.yaml"), "utf8")).toMatch(new RegExp(`^mapping: ${TRIAL_SHEET.mapping}$`, "m"));
    // The demo's rate-import walkthrough shows the same workbook, so the dashboard shots on that page are of it.
    const index = JSON.parse(readFileSync(join(REPO, "apps/demo/public/data/ingest/index.json"), "utf8")) as { walkthroughs: { id: string }[] };
    expect(index.walkthroughs.map((w) => w.id)).toEqual([TRIAL_SHEET.golden.toLowerCase()]);
    const mapping = readFileSync(join(dir, "mapping.yaml"), "utf8");
    for (const id of mapping.matchAll(/\bid: ([\w-]+)/g)) expect(id[1]!.startsWith(TRIAL_SHEET.tariffPrefix), id[1]).toBe(true);
  });
});
