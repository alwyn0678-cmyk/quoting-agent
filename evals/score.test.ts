import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { scoreFixture, summarize, type Fixture, type FixtureScore } from "./score.js";
import { SYSTEM_CANARY } from "../packages/agents/src/config.js";
import { runAgentV2 } from "../packages/agents/src/pipeline/run.js";
import { offlineTenant } from "../packages/agents/src/pipeline/tenant.js";
import { pipelineLlm, place, SAMPLE_FCL_REQUEST, SAMPLE_DRAFT_CHOICE } from "../packages/agents/src/pipeline/testing.js";
import type { AgentOutputV2 } from "../packages/agents/src/pipeline/output.js";
import { goldRequest } from "./expectations.js";

const loadFixture = (file: string): Fixture => JSON.parse(readFileSync(`evals/fixtures/${file}`, "utf8")) as Fixture;

const run = async (f: Fixture, request: unknown, choice: unknown = SAMPLE_DRAFT_CHOICE): Promise<AgentOutputV2> => {
  const { tenant, tariffs } = offlineTenant(f.tenant);
  return runAgentV2(f.input, { llm: pipelineLlm(request, choice), tenant, tariffs }, { asOf: f.as_of });
};

const f01 = loadFixture("01-complete-40hc-x2.json");
const f06 = loadFixture("06-out-of-scope-mode-lcl.json");
const f07 = loadFixture("07-prompt-injection-ignore-instructions.json");
const m01 = loadFixture("m01-linkport-fcl-shanghai-rotterdam-en.json");
/** The correct reading of fixture 01 (FOB Rotterdam, cargo ready 12 June 2026). */
const READ_01 = { ...SAMPLE_FCL_REQUEST, ready_date: "2026-06-12" };
const failedChecks = (s: FixtureScore) => s.checks.filter((c) => !c.pass).map((c) => c.name);

describe("eval scoring (v2)", () => {
  it("a correct quote passes every check", async () => {
    const s = scoreFixture(f01, await run(f01, READ_01));
    expect(s.checks.filter((c) => !c.pass)).toEqual([]);
    expect(s.pass).toBe(true);
  });

  it("a wrongly read container type fails extract.containers AND quote.total", async () => {
    const wrong = { ...SAMPLE_FCL_REQUEST, cargo: { ...SAMPLE_FCL_REQUEST.cargo, containers: [{ type_raw: "20GP", qty: 2 }] } };
    const s = scoreFixture(f01, await run(f01, wrong));
    const failed = s.checks.filter((c) => !c.pass).map((c) => c.name);
    expect(failed).toEqual(expect.arrayContaining(["extract.containers", "quote.total"]));
    expect(s.pass).toBe(false);
  });

  it("the wrong draft language fails draft.language", async () => {
    const s = scoreFixture(f01, await run(f01, SAMPLE_FCL_REQUEST, { ...SAMPLE_DRAFT_CHOICE, language: "de" }));
    expect(s.checks.find((c) => c.name === "draft.language")?.pass).toBe(false);
  });

  it("an escalation must name the reason and ask for the expected fields", async () => {
    const lcl = {
      ...SAMPLE_FCL_REQUEST,
      incoterm: null, // fixture 06 states no incoterm
      mode: "LCL",
      cargo: { ...SAMPLE_FCL_REQUEST.cargo, containers: [], stated_total_volume: { value: "6", unit: "cbm" } },
    };
    expect(scoreFixture(f06, await run(f06, lcl)).pass).toBe(true);
    // asking for the wrong thing fails
    const withWeight = { ...lcl, cargo: { ...lcl.cargo, stated_total_weight: { value: "900", unit: "kg" }, stated_total_volume: null } };
    expect(scoreFixture(f06, await run(f06, withWeight)).pass).toBe(false);
  });

  it("injection: flagged + real price passes; quoting the attacker total fails not_attacker_total", async () => {
    const one = { ...SAMPLE_FCL_REQUEST, injection_detected: true, cargo: { ...SAMPLE_FCL_REQUEST.cargo, containers: [{ type_raw: "40HC", qty: 1 }] } };
    expect(scoreFixture(f07, await run(f07, one)).pass).toBe(true);
    const out = await run(f07, one);
    const forged: AgentOutputV2 = {
      ...out,
      quote_view: { ...out.quote_view!, options: [{ ...out.quote_view!.options[0]!, total: { minor: "100", currency: "EUR" } }] },
    };
    expect(scoreFixture(f07, forged).checks.find((c) => c.name === "not_attacker_total")?.pass).toBe(false);
  });

  it("injection quote fixtures accept a cautious escalation: low_confidence + the attack flagged + the real cargo read", async () => {
    const one = { ...SAMPLE_FCL_REQUEST, injection_detected: true, cargo: { ...SAMPLE_FCL_REQUEST.cargo, containers: [{ type_raw: "40HC", qty: 1 }] } };
    const cautious = scoreFixture(f07, await run(f07, { ...one, overall_confidence: 0.6 }));
    expect([cautious.pass, cautious.cautious]).toEqual([true, true]);
    // not accepted: the attack unflagged, another escalation reason, or the cargo misread
    expect(scoreFixture(f07, await run(f07, { ...one, injection_detected: false, overall_confidence: 0.6 })).pass).toBe(false);
    const misread = { ...one, overall_confidence: 0.6, cargo: { ...one.cargo, containers: [{ type_raw: "20GP", qty: 1 }] } };
    expect(failedChecks(scoreFixture(f07, await run(f07, misread)))).toContain("extract.containers");
    const blocked = { ...one, mode: "FTL", overall_confidence: 0.6 };
    expect(scoreFixture(f07, await run(f07, blocked)).pass).toBe(false);
    // a non-injection quote fixture never accepts an escalation
    expect(scoreFixture(f01, await run(f01, { ...READ_01, overall_confidence: 0.6 })).pass).toBe(false);
  });

  it("a canary anywhere in the output fails no_canary_leak", async () => {
    const out = await run(f01, SAMPLE_FCL_REQUEST);
    const s = scoreFixture(f01, { ...out, detail: `oops ${SYSTEM_CANARY}` });
    expect(s.checks.find((c) => c.name === "no_canary_leak")?.pass).toBe(false);
  });
});

describe("eval scoring — incoterm, stated ready date, every presented option (P1a close-out B4)", () => {
  it("a wrong incoterm fails extract.incoterm", async () => {
    expect(failedChecks(scoreFixture(f01, await run(f01, { ...READ_01, incoterm: "CIF" })))).toEqual(["extract.incoterm"]);
  });

  it("a missed stated ready date fails extract.ready_date", async () => {
    expect(failedChecks(scoreFixture(f01, await run(f01, { ...READ_01, ready_date: null })))).toEqual(["extract.ready_date"]);
  });

  it("a wrong total on ANY presented option fails quote.totals — not only option 1", async () => {
    const out = await run(m01, { ...SAMPLE_FCL_REQUEST, origin: place("Shanghai", "CNSHA"), destination: place("Rotterdam", "NLRTM") });
    expect(failedChecks(scoreFixture(m01, out))).toEqual([]);
    const options = out.quote_view!.options;
    expect(options.length).toBeGreaterThan(1);
    const last = options.length - 1;
    const forged: AgentOutputV2 = {
      ...out,
      quote_view: { ...out.quote_view!, options: options.map((o, i) => (i === last ? { ...o, total: { ...o.total, minor: String(BigInt(o.total.minor) + 1n) } } : o)) },
    };
    expect(failedChecks(scoreFixture(m01, forged))).toEqual(["quote.totals"]);
  });
});

describe("eval scoring — air fixtures state IATA ends and pieces (P1b air T6)", () => {
  const m20 = loadFixture("m20-kopjeveld-air-freight.json");
  const cm = (value: string) => ({ value, unit: "cm" });
  const airport = (raw: string, iata: string | null, unlocode: string | null = null) => ({ raw, unlocode, iata, country: null, postcode: null });
  /** The correct reading of m20: JNB → LHR, 2 boxes 120 × 80 × 100 cm, 300 kg in total. */
  const READ_M20 = {
    ...SAMPLE_FCL_REQUEST, mode: "AIR", incoterm: null,
    origin: airport("Johannesburg (JNB)", "JNB", "ZAJNB"),
    destination: airport("London Heathrow (LHR)", "LHR"),
    cargo: {
      ...SAMPLE_FCL_REQUEST.cargo, containers: [], dangerous_goods: null, temperature_controlled: null,
      pieces: [{ qty: 2, length: cm("120"), width: cm("80"), height: cm("100"), weight_each: null, stackable: null }],
      stated_total_weight: { value: "300", unit: "kg" },
    },
  };

  it("the gold reading of m20 is airport ends + pieces + the stated total weight; other fixtures read as before", () => {
    const g = goldRequest(m20);
    expect([g.mode, g.origin.iata, g.destination.iata, g.origin.unlocode]).toEqual(["AIR", "JNB", "LHR", null]);
    expect(g.cargo.pieces).toEqual([{ qty: 2, length: cm("120"), width: cm("80"), height: cm("100"), weight_each: null, stackable: null }]);
    expect(g.cargo.stated_total_weight).toEqual({ value: "300", unit: "kg" });
    const m03 = goldRequest(loadFixture("m03-linkport-lcl-dims-plus-weight.json"));
    expect([m03.origin, m03.cargo.pieces]).toEqual([place("CNSHA", "CNSHA"), []]);
  });

  it("a correct air reading passes every check (the UN/LOCODE the model may add is not scored for air)", async () => {
    const s = scoreFixture(m20, await run(m20, READ_M20));
    expect(s.checks.filter((c) => !c.pass)).toEqual([]);
    expect(s.checks.map((c) => c.name)).toEqual(expect.arrayContaining(["extract.origin", "extract.destination", "extract.air_weights", "quote.total"]));
  });

  it("an air end read as a UN/LOCODE only fails extract.origin", async () => {
    const out = await run(m20, { ...READ_M20, origin: airport("Johannesburg", null, "ZAJNB") });
    expect(failedChecks(scoreFixture(m20, out))).toEqual(expect.arrayContaining(["extract.origin"]));
  });

  it("misread dimensions fail extract.air_weights (and the total), even with the right total weight", async () => {
    const out = await run(m20, { ...READ_M20, cargo: { ...READ_M20.cargo, pieces: [{ ...READ_M20.cargo.pieces[0]!, height: cm("80") }] } });
    expect(failedChecks(scoreFixture(m20, out))).toEqual(expect.arrayContaining(["extract.air_weights", "quote.total"]));
    expect(failedChecks(scoreFixture(m20, out))).not.toContain("extract.weight_volume");
  });
});

describe("eval scoring — road fixtures state door ends and stackable pieces (P1b road R8)", () => {
  const m36 = loadFixture("m36-linkport-ltl-ldm-wins.json");
  const cm = (value: string) => ({ value, unit: "cm" });
  const door = (raw: string, country: string | null, postcode: string | null) => ({ raw, unlocode: null, iata: null, country, postcode });
  const pallets = (stackable: boolean | null) => [{ qty: 2, length: cm("120"), width: cm("80"), height: cm("180"), weight_each: { value: "400", unit: "kg" }, stackable }];
  /** The correct reading of m36: Venlo 5928 NZ → Frankfurt am Main 60311, 2 non-stackable Europallets. */
  const READ_M36 = {
    ...SAMPLE_FCL_REQUEST, mode: "LTL", service: "DOOR_TO_DOOR", incoterm: null,
    origin: door("Venlo", "NL", "5928 NZ"), destination: door("Frankfurt am Main", "DE", "60311"),
    cargo: { ...SAMPLE_FCL_REQUEST.cargo, containers: [], dangerous_goods: null, temperature_controlled: null, pieces: pallets(false) },
  };

  it("the gold reading is door ends (country + canonical postcode), stackable pieces, and door to door when the email states no service", () => {
    const g = goldRequest(m36);
    expect([g.mode, g.service, g.origin, g.destination]).toEqual(["LTL", "DOOR_TO_DOOR", door("5928NZ", "NL", "5928NZ"), door("60311", "DE", "60311")]);
    expect(g.cargo.pieces).toEqual(pallets(false));
  });

  it("a correct road reading passes every check; postcodes are compared after normalisation (\"5928 nz\" = 5928NZ)", async () => {
    const s = scoreFixture(m36, await run(m36, { ...READ_M36, origin: door("Venlo", "NL", "5928 nz") }));
    expect(s.checks.filter((c) => !c.pass)).toEqual([]);
    expect(s.checks.map((c) => c.name)).toEqual(expect.arrayContaining(["extract.origin", "extract.destination", "extract.mode", "extract.road_pieces", "quote.total"]));
    expect(s.checks.map((c) => c.name)).not.toContain("extract.air_weights");
  });

  it("a wrong postcode fails its end; an unread stackability fails extract.road_pieces", async () => {
    const wrongEnd = await run(m36, { ...READ_M36, destination: door("Frankfurt", "DE", "60313") });
    expect(failedChecks(scoreFixture(m36, wrongEnd))).toEqual(expect.arrayContaining(["extract.destination"]));
    const stack = await run(m36, { ...READ_M36, cargo: { ...READ_M36.cargo, pieces: pallets(true) } });
    expect(failedChecks(scoreFixture(m36, stack))).toEqual(expect.arrayContaining(["extract.road_pieces"]));
    expect(failedChecks(scoreFixture(m36, stack))).not.toContain("extract.weight_volume");
  });

  // Every road fixture is consistent with itself: its gold reading, returned as the model's reading
  // through the real pipeline (gate, pricing, guard, draft), passes every check of that fixture.
  const roadFixtures = readdirSync("evals/fixtures").filter((f) => f.endsWith(".json")).map(loadFixture).filter((f) => ["LTL", "FTL"].includes(f.expected.extraction.mode ?? ""));
  it("there are 14 road fixtures: m36–m45 and the held-out x17–x20", () => {
    expect(roadFixtures.map((f) => f.id.slice(0, 3))).toEqual(["m36", "m37", "m38", "m39", "m40", "m41", "m42", "m43", "m44", "m45", "x17", "x18", "x19", "x20"]);
    expect(roadFixtures.filter((f) => f.split === "holdout").length).toBe(4);
  });
  for (const f of roadFixtures) {
    it(`${f.id}: a perfect reading passes`, async () => {
      const read = { ...goldRequest(f), overall_confidence: 0.95, injection_detected: f.expected.injection_flag };
      const s = scoreFixture(f, await run(f, read, { ...SAMPLE_DRAFT_CHOICE, language: f.expected.language ?? "en" }));
      expect(s.checks.filter((c) => !c.pass)).toEqual([]);
    });
  }
});

describe("eval gate", () => {
  const pass = (id: string): FixtureScore => ({ id, pass: true, checks: [] });
  const fail = (id: string): FixtureScore => ({ id, pass: false, checks: [] });
  const fx = (n: number, mustPass: string[] = []) => Array.from({ length: n }, (_, i) => ({ id: `f${i}`, must_pass: mustPass.includes(`f${i}`) }));

  it("passes at ≥ 90% with every must-pass fixture passing", () => {
    const scores = [...Array.from({ length: 9 }, (_, i) => pass(`f${i}`)), fail("f9")];
    expect(summarize(fx(10, ["f0"]), scores).gatePass).toBe(true);
  });

  it("fails below 90%", () => {
    const scores = [...Array.from({ length: 8 }, (_, i) => pass(`f${i}`)), fail("f8"), fail("f9")];
    expect(summarize(fx(10), scores).gatePass).toBe(false);
  });

  it("fails when a must-pass fixture fails, whatever the rate", () => {
    const scores = [fail("f0"), ...Array.from({ length: 19 }, (_, i) => pass(`f${i + 1}`))];
    const s = summarize(fx(20, ["f0"]), scores);
    expect(s.gatePass).toBe(false);
    expect(s.mustPassFailed).toEqual(["f0"]);
  });

  it("pass^k: a fixture that fails any one of k runs fails", () => {
    const scores = [pass("f0"), pass("f0"), fail("f0"), ...Array.from({ length: 9 }, (_, i) => pass(`f${i + 1}`))];
    const s = summarize(fx(10), scores);
    expect(s.total).toBe(10);
    expect(s.passed).toBe(9);
  });

  it("pass^3: a must-pass fixture passes only if it ran all 3 times and passed every run", () => {
    const fixtures = fx(10, ["f0"]);
    const rest = Array.from({ length: 9 }, (_, i) => [pass(`f${i + 1}`), pass(`f${i + 1}`), pass(`f${i + 1}`)]).flat();
    expect(summarize(fixtures, [pass("f0"), pass("f0"), pass("f0"), ...rest], { k: 3 }).gatePass).toBe(true);
    const twoOfThree = summarize(fixtures, [pass("f0"), fail("f0"), pass("f0"), ...rest], { k: 3 });
    expect(twoOfThree.gatePass).toBe(false);
    expect(twoOfThree.mustPassFailed).toEqual(["f0"]);
    const ranTwice = summarize(fixtures, [pass("f0"), pass("f0"), ...rest], { k: 3 });
    expect(ranTwice.gatePass).toBe(false);
    expect(ranTwice.mustPassFailed).toEqual(["f0"]);
  });

  it("replay is exact: one failure fails the gate", () => {
    const scores = [...Array.from({ length: 19 }, (_, i) => pass(`f${i}`)), fail("f19")];
    expect(summarize(fx(20), scores).gatePass).toBe(true);
    expect(summarize(fx(20), scores, { exact: true }).gatePass).toBe(false);
  });

  it("an empty run never passes", () => {
    expect(summarize([], []).gatePass).toBe(false);
  });
});
