import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installUnlocodePorts, isKnownLocode, unlocodeLoaded } from "../../../core/src/places/locodes.js";
import { loadUnlocodeFile } from "./unlocode.js";

/** The local UN/LOCODE port list (npm run data:unlocode) is installed when present, else the curated list only (C5). */
describe("loading the local UN/LOCODE port list", () => {
  const dir = mkdtempSync(join(tmpdir(), "unlocode-test-"));
  const file = (name: string, text: string) => {
    const path = join(dir, name);
    writeFileSync(path, text);
    return path;
  };
  afterEach(() => installUnlocodePorts(null));

  it("an absent file leaves the curated list only", () => {
    expect(loadUnlocodeFile(join(dir, "absent.json"))).toBe(false);
    expect(unlocodeLoaded()).toBe(false);
  });
  it("a present file is installed", () => {
    const path = file("ports.json", JSON.stringify({ release: "2025-1", ports: [["SEGOT", "12345", "Göteborg", "Goteborg"]] }));
    expect(loadUnlocodeFile(path)).toBe(true);
    expect(unlocodeLoaded()).toBe(true);
    expect(isKnownLocode("SEGOT")).toBe(true);
  });
  it.each([
    ["not JSON", "{"],
    ["no ports array", JSON.stringify({ release: "2025-1" })],
    ["a malformed entry", JSON.stringify({ ports: [["GENOA", "x", "Genoa"]] })],
  ])("a present file that is %s fails closed: it throws and nothing is installed", (_, text) => {
    expect(() => loadUnlocodeFile(file("bad.json", text))).toThrow();
    expect(unlocodeLoaded()).toBe(false);
  });
  it("the suite never reads a downloaded list (vitest.setup.ts)", () => {
    expect(process.env.QUOTEAGENT_UNLOCODE).toBe("off");
    rmSync(dir, { recursive: true, force: true });
  });
});
