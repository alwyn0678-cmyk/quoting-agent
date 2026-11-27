import { describe, it, expect } from "vitest";
import { cpSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { EXTRACTION_MODEL } from "../packages/agents/src/config.js";

describe("eval runner — replay is tied to the configured models (P1a close-out B3)", () => {
  it("cassettes recorded on another model abort the whole run with a re-record error (no score, no gate line)", () => {
    const dir = mkdtempSync(join(tmpdir(), "qa-cassettes-"));
    cpSync("examples/cassettes", dir, { recursive: true });
    for (const f of readdirSync(dir)) {
      const c = JSON.parse(readFileSync(join(dir, f), "utf8")) as { model: string };
      writeFileSync(join(dir, f), JSON.stringify({ ...c, model: "anthropic/claude-sonnet-4-6" }));
    }
    // Hermetic: replay mode (no provider, no network), no .env loaded.
    const r = spawnSync(process.execPath, ["--import", "tsx", "evals/run.ts", "01-complete"], {
      env: { ...process.env, QUOTEAGENT_MODEL: "demo/replay", QUOTEAGENT_CASSETTES: dir, QUOTEAGENT_RECORD: "" },
      encoding: "utf8",
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`cassettes recorded on anthropic/claude-sonnet-4-6, configured ${EXTRACTION_MODEL} — re-record`);
    expect(r.stdout).not.toContain("fixtures pass");
  }, 60_000);
});
