import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";

/** The CLI as a user runs it: keyless demo mode (replayed model responses, no .env, no network). */
const cli = (...args: string[]) =>
  spawnSync(process.execPath, ["--import", "tsx", "apps/cli/src/main.ts", ...args], {
    env: { ...process.env, QUOTEAGENT_MODEL: "demo/replay", QUOTEAGENT_RECORD: "" },
    encoding: "utf8",
  });

const M01 = "evals/fixtures/m01-linkport-fcl-shanghai-rotterdam-en.json";

describe("CLI --fresh-mock-world (P1a close-out D4)", () => {
  it("without it, a mock-world run dated today escalates on the pinned 2026-10-21 FX snapshot", () => {
    const r = cli(M01, "--as-of", "2026-11-27");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("fx_invalid");
    expect(r.stdout).not.toContain("FRESH MOCK WORLD");
  }, 60_000);

  it("with it, the run says so clearly and quotes on the re-dated world", () => {
    const r = cli(M01, "--as-of", "2026-11-27", "--fresh-mock-world");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("FRESH MOCK WORLD — mock FX snapshot and tariff validity re-dated +37 days (2026-10-21 → 2026-11-27)");
    expect(r.stdout).toContain("=== DRAFT REPLY");
  }, 60_000);
});

describe("CLI air quote (P1b air T6)", () => {
  it("the keyless demo quotes the JNB → LHR air request on its chargeable weight", () => {
    const r = cli("evals/fixtures/m20-kopjeveld-air-freight.json");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("DEMO MODE");
    expect(r.stdout).toContain("Mode: AIR");
    expect(r.stdout).toContain("Johannesburg (JNB) → London (LHR)");
    expect(r.stdout).toMatch(/Chargeable weight 320[.,]0 kg/);
    expect(r.stdout).toContain("ZAR 22672.18");
  }, 60_000);
});
