import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { GoldenExpected } from "../../packages/rates/src/testing/golden/kit.js";
import { checkCase, type RunResult } from "./check.js";

/**
 * npm run eval:ingest — the golden rate-sheet set G01–G12 through its saved mappings (P2a design §7; research
 * D8). Hermetic: it reads only the committed files of evals/ingest/<id>/ (no network, no keys, no model) and
 * runs the deterministic import exactly as the CLI and the dashboard do (importRateFile). Bar for the saved-
 * template path: precision = recall = 100 % on every scored run, every planted code raised and nothing
 * unplanned, every reconciliation balanced with its planted counts, the activation states as planted, G02's
 * diff equal to its own Changed Corridors tab, and G12's runs passing 5 times each (pass^5).
 */

const DIR = fileURLToPath(new URL(".", import.meta.url));

export function loadCase(id: string): Parameters<typeof checkCase>[0] {
  const at = join(DIR, id);
  return {
    expected: JSON.parse(readFileSync(join(at, "expected.json"), "utf8")) as GoldenExpected,
    bytes: (name) => new Uint8Array(readFileSync(join(at, name))),
    text: (name) => readFileSync(join(at, name), "utf8"),
  };
}

export const caseIds = (): string[] => readdirSync(DIR).filter((d) => /^G\d{2}$/.test(d) && existsSync(join(DIR, d, "expected.json"))).sort();

const pct = (x: number | null) => (x === null ? "  —  " : `${(x * 100).toFixed(1)}%`);

async function main(): Promise<void> {
  const ids = caseIds();
  const results: RunResult[] = [];
  for (const id of ids) {
    const c = loadCase(id);
    console.log(`${id}  ${c.expected.source_name} — ${c.expected.title}`);
    for (const r of await checkCase(c)) {
      results.push(r);
      const codes = r.codes.length === 0 ? "no issue" : [...new Set(r.codes.map((x) => x.split(" @")[0]))].map((code) => `${code}${r.codes.filter((x) => x.split(" @")[0] === code).length > 1 ? ` ×${r.codes.filter((x) => x.split(" @")[0] === code).length}` : ""}`).join(", ");
      console.log(`  ${r.pass ? "PASS" : "FAIL"}${r.repeat > 1 ? `^${r.repeat}` : "  "}  ${r.run}`);
      console.log(`          ${r.lines} lines · precision ${pct(r.precision)} · recall ${pct(r.recall)} · ${r.reconciliation} · ${r.status}`);
      console.log(`          codes: ${codes}`);
      for (const f of r.failures) console.log(`          ✗ ${f}`);
    }
  }
  const scored = results.filter((r) => r.precision !== null);
  const failed = results.filter((r) => !r.pass);
  console.log("");
  console.log(`eval:ingest — ${ids.length} golden sheets, ${results.length} runs: ${results.length - failed.length}/${results.length} pass`);
  console.log(`  saved-template path: precision ${scored.every((r) => r.precision === 1) ? "100%" : "BELOW 100%"}, recall ${scored.every((r) => r.recall === 1) ? "100%" : "BELOW 100%"} on ${scored.length} scored runs (bar 100 %)`);
  if (failed.length > 0) {
    console.log(`  FAILED: ${failed.map((r) => `${r.sheet} "${r.run}"`).join("; ")}`);
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
