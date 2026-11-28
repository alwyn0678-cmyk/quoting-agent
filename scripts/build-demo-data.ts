import { parseArgs } from "node:util";
import { buildDemoData, checkDemoFiles, demoFiles, writeDemoFiles, DEMO_DATA_DIR } from "./demo/export.js";

/**
 * Builds the public demo's data (npm run demo:data): the curated golden-set fixtures (scripts/demo/
 * examples.ts) through the real v2 pipeline in replay mode — recorded model responses, pinned mock
 * world, no key, no network — written to apps/demo/public/data/ (index.json + traces/<fixture>.json).
 * Fails if any example's outcome differs from its fixture expectation.
 *   --check   write nothing; exit 1 if the committed data differs from a fresh export (CI).
 */

// Hermetic like eval:replay: a UN/LOCODE list installed by `npm run data:unlocode` must not change the demo.
process.env.QUOTEAGENT_UNLOCODE = "off";
async function main(): Promise<void> {
  const { values } = parseArgs({ options: { check: { type: "boolean", default: false } } });
  const files = demoFiles(await buildDemoData());
  if (values.check) {
    const problems = checkDemoFiles(files, DEMO_DATA_DIR);
    if (problems.length > 0) {
      console.error(`demo data is stale (run npm run demo:data and commit):\n  ${problems.join("\n  ")}`);
      process.exit(1);
    }
    console.log(`demo data is fresh (${Object.keys(files).length} files)`);
    return;
  }
  writeDemoFiles(files, DEMO_DATA_DIR);
  console.log(`wrote ${Object.keys(files).length} files to apps/demo/public/data`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
