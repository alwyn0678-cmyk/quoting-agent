import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { G03_EXPECTED, G03_MAPPING } from "../packages/rates/src/testing/golden/g03.js";
import { G07_EXPECTED, G07_MAPPING } from "../packages/rates/src/testing/golden/g07.js";
import { GOLDEN } from "../packages/rates/src/testing/golden/index.js";
import { INGEST_DIR, checkGolden } from "./gen-messy-sheets.js";

/** P2a C1b: the committed golden set G01–G12 is exactly what the seeded generator renders — and G03/G07 are the
 *  in-test sheets of packages/rates, so the unit tests and the eval read one definition. */

describe("gen-messy-sheets: the committed golden set is in step with the generator", () => {
  it("every committed file (sheets by content, mappings, expectations, G02-prev) equals a fresh render", async () => {
    expect(await checkGolden()).toEqual([]);
    expect(GOLDEN.map((g) => g.id)).toEqual(["G01", "G02", "G03", "G04", "G05", "G06", "G07", "G08", "G09", "G10", "G11", "G12"]);
  }, 30_000);
  it("G03 and G07 are the in-test definitions: same mapping text, same canonical lines", () => {
    const [g03, g07] = [GOLDEN.find((g) => g.id === "G03")!, GOLDEN.find((g) => g.id === "G07")!];
    expect([g03.mappings["mapping.yaml"], g07.mappings["mapping.yaml"]]).toEqual([G03_MAPPING.trimStart(), G07_MAPPING.trimStart()]);
    expect(g03.lines.map(({ included: _i, ...l }) => l)).toEqual(G03_EXPECTED);
    expect(g07.lines).toEqual(G07_EXPECTED);
  });
  it("a changed or stray committed file is reported", async () => {
    const dir = mkdtempSync(join(tmpdir(), "golden-"));
    try {
      cpSync(INGEST_DIR, dir, { recursive: true });
      writeFileSync(join(dir, "G04", "mapping.yaml"), "mapping: tampered\n");
      writeFileSync(join(dir, "G04", "notes.txt"), "stray\n");
      expect(await checkGolden(dir)).toEqual(["G04/notes.txt: not rendered by the generator", "G04/mapping.yaml: differs from the generator's render"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
