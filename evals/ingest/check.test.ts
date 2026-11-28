import { describe, expect, it } from "vitest";
import { G02 } from "../../packages/rates/src/testing/golden/g02.js";
import { G04 } from "../../packages/rates/src/testing/golden/g04.js";
import { G11 } from "../../packages/rates/src/testing/golden/g11.js";
import { expectedOf, renderFile, type GoldenExpected, type GoldenSheet } from "../../packages/rates/src/testing/golden/kit.js";
import { checkCase } from "./check.js";
import { caseIds, loadCase } from "./run.js";

/** P2a C1c: the golden-set check passes the committed set and fails each kind of drift it exists to catch. */

async function inMemory(g: GoldenSheet, patch: (e: GoldenExpected) => void = () => {}) {
  const files = new Map<string, Uint8Array>();
  for (const f of g.files) files.set(f.name, await renderFile(f));
  const texts = new Map<string, string>(Object.entries(g.mappings));
  for (const [k, v] of Object.entries(g.previous ?? {})) texts.set(k, JSON.stringify(v));
  const expected = structuredClone(expectedOf(g));
  patch(expected);
  return checkCase({ expected, bytes: (n) => files.get(n)!, text: (n) => texts.get(n)! });
}
const failures = (rs: Awaited<ReturnType<typeof checkCase>>) => rs.flatMap((r) => r.failures);

describe("eval:ingest's check", () => {
  it("passes every run of the committed golden set G01–G12", async () => {
    expect(caseIds()).toHaveLength(12);
    for (const id of caseIds()) {
      const rs = await checkCase(loadCase(id));
      expect({ id, failures: failures(rs) }).toEqual({ id, failures: [] });
    }
  }, 60_000);
  it("fails a planted code that is not raised, and a raised code that is not planted", async () => {
    const missing = await inMemory(G04, (e) => { e.runs[0]!.expect.codes.push("INGEST_UNKNOWN_PLACE @LCL!B5"); });
    expect(failures(missing)).toEqual(["codes: planted INGEST_UNKNOWN_PLACE @LCL!B5 was not raised"]);
    const extra = await inMemory(G04, (e) => { e.runs[0]!.expect.codes = []; });
    expect(failures(extra)).toEqual(["codes: INGEST_NOTE_WITH_AMOUNT @LCL!A14 was raised and is not planted"]);
  });
  it("fails a canonical line the import does not produce (precision and recall below 100 %), and an included code that differs", async () => {
    const rate = await inMemory(G04, (e) => { e.lines[0]!.charges[0]!.rate = "49"; });
    expect(failures(rate)[0]).toBe("lines: precision 0.875, recall 0.875");
    const incl = await inMemory(G11, (e) => { e.lines[0]!.included = ["BAF"]; });
    expect(failures(incl)).toEqual([expect.stringMatching(/^included: Atlântico Sul Lines .*\[BAF,THC_O\] ≠ \[BAF\]$/)]);
  });
  it("fails reconciliation counts that are not the planted ones", async () => {
    const r = await inMemory(G04, (e) => { e.runs[0]!.expect.reconciliation[0]!.mapped = 7; });
    expect(failures(r)).toEqual([expect.stringMatching(/^reconciliation: /)]);
  });
  it("G02's oracle: our diff must equal the sheet's Changed Corridors tab", async () => {
    expect(failures(await inMemory(G02))).toEqual([]);
    const wrong = await inMemory(G02, (e) => { e.oracle!.places.Ningbo = "CNSHA"; });
    expect(failures(wrong).filter((f) => f.startsWith("oracle:"))).toHaveLength(2);
  });
});
