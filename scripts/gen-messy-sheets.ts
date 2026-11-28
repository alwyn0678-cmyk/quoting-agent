import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ExcelJS from "exceljs";
import { GOLDEN } from "../packages/rates/src/testing/golden/index.js";
import { expectedOf, renderFile, type GoldenSheet } from "../packages/rates/src/testing/golden/kit.js";

/**
 * Renders the golden set G01–G12 (research "Synthetic messy-sheet golden set"; P2a design §7) into
 * `evals/ingest/<id>/`: each sheet as a real .xlsx / .csv (and G12's .xlsm) from its canonical, mock-world-style
 * lines with the research's layout quirks, its saved mapping(s), G02's previous snapshot, and `expected.json`
 * (the canonical lines, the planted codes, the reconciliation counts, the reviewer inputs). Seeded: the same
 * files every run (rates INVENTED by a fixed-seed generator per sheet). G03 and G07 are the in-test sheets of
 * `packages/rates/src/testing/golden/` — one definition, so the eval and the unit tests cannot drift.
 *
 *   npm run golden:gen            write the files
 *   npm run golden:gen -- --check exit 1 if a committed file differs from what the generator renders
 *
 * An .xlsx is compared by content (sheets, cells, merges, hidden rows/columns), since its ZIP carries timestamps.
 */

export const INGEST_DIR = fileURLToPath(new URL("../evals/ingest/", import.meta.url));

/** Everything a golden sheet commits, by file name. */
export async function renderGolden(g: GoldenSheet): Promise<Map<string, { bytes: Uint8Array; xlsx: boolean }>> {
  const out = new Map<string, { bytes: Uint8Array; xlsx: boolean }>();
  const enc = new TextEncoder();
  for (const f of g.files) out.set(f.name, { bytes: await renderFile(f), xlsx: f.kind === "xlsx" });
  for (const [name, text] of Object.entries(g.mappings)) out.set(name, { bytes: enc.encode(text), xlsx: false });
  for (const [name, tariffs] of Object.entries(g.previous ?? {})) out.set(name, { bytes: enc.encode(`${JSON.stringify(tariffs, null, 2)}\n`), xlsx: false });
  out.set("expected.json", { bytes: enc.encode(`${JSON.stringify(expectedOf(g), null, 2)}\n`), xlsx: false });
  return out;
}

/** A workbook's content, independent of its ZIP timestamps. */
async function xlsxContent(bytes: Uint8Array): Promise<string> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(bytes) as unknown as ExcelJS.Buffer);
  return JSON.stringify(wb.worksheets.map((ws) => {
    const cells: [string, unknown][] = [];
    const hiddenRows: number[] = [];
    ws.eachRow({ includeEmpty: true }, (row, r) => {
      if (row.hidden) hiddenRows.push(r);
      row.eachCell({ includeEmpty: false }, (c) => cells.push([c.address, c.value instanceof Date ? c.value.toISOString() : c.value]));
    });
    const hiddenCols = Array.from({ length: ws.columnCount }, (_, i) => i + 1).filter((c) => ws.getColumn(c).hidden);
    return { name: ws.name, state: ws.state, merges: [...((ws.model as { merges?: string[] }).merges ?? [])].sort(), hiddenRows, hiddenCols, cells };
  }));
}

/** The differences between the committed golden set and a fresh render (empty = in step). */
export async function checkGolden(dir = INGEST_DIR): Promise<string[]> {
  const problems: string[] = [];
  for (const g of GOLDEN) {
    const want = await renderGolden(g);
    const at = join(dir, g.id);
    const have = existsSync(at) ? readdirSync(at) : [];
    for (const extra of have.filter((n) => !want.has(n))) problems.push(`${g.id}/${extra}: not rendered by the generator`);
    for (const [name, f] of want) {
      const path = join(at, name);
      if (!existsSync(path)) {
        problems.push(`${g.id}/${name}: missing`);
        continue;
      }
      const committed = new Uint8Array(readFileSync(path));
      const same = f.xlsx ? (await xlsxContent(committed)) === (await xlsxContent(f.bytes)) : Buffer.compare(Buffer.from(committed), Buffer.from(f.bytes)) === 0;
      if (!same) problems.push(`${g.id}/${name}: differs from the generator's render`);
    }
  }
  return problems;
}

async function main(): Promise<void> {
  if (process.argv.includes("--check")) {
    const problems = await checkGolden();
    for (const p of problems) console.error(`  ${p}`);
    console.log(problems.length === 0 ? `golden set in step with the generator (${GOLDEN.length} sheets)` : `${problems.length} difference(s): run npm run golden:gen`);
    process.exit(problems.length === 0 ? 0 : 1);
  }
  for (const g of GOLDEN) {
    const at = join(INGEST_DIR, g.id);
    mkdirSync(at, { recursive: true });
    const files = await renderGolden(g);
    for (const [name, f] of files) writeFileSync(join(at, name), f.bytes);
    console.log(`${g.id}  ${[...files.keys()].join(", ")}`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
