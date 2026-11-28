import { Dec } from "../../packages/core/src/money/dec.js";
import { importRateFile, parseMappingYaml, readRateFile, type ImportReport, type ImportTariff } from "../../packages/rates/src/index.js";
import { asExpected, lineSignature, scoreLines } from "../../packages/rates/src/testing/score.js";
import type { ChangedCorridorsOracle, GoldenExpected, GoldenLine, GoldenRun } from "../../packages/rates/src/testing/golden/kit.js";
import { cellAt, colNumber, type GridSheet } from "../../packages/rates/src/read/grid.js";
import { normalizeHeader } from "../../packages/rates/src/mapping.js";

/**
 * The golden-set check (research D8, P2a design §7): one golden sheet's committed files through its saved
 * mapping(s), run by run. A run passes when
 *  - lines: precision = recall = 100 % against the canonical lines (key + charges + validity, D8), and each
 *    line's included codes match (D3) — on the lines activation would store when the reviewer types an end date;
 *  - codes: the stored issue list equals the planted one exactly, as a multiset of code @ cell (so every planted
 *    code is raised and nothing unplanned — blocking or warning — is);
 *  - reconciliation: every table balances and its counts are the planted ones;
 *  - the activation state (and the preview's, under a reviewer date), the diff counts and any `same_as` match;
 * and, for G02, our diff against G02-prev equals the sheet's own "Changed Corridors" tab. Hermetic: files are
 * read through the given readers, nothing else.
 */

export interface CaseFiles {
  expected: GoldenExpected;
  bytes(name: string): Uint8Array;
  text(name: string): string;
}

export interface RunResult {
  sheet: string;
  run: string;
  pass: boolean;
  failures: string[];
  lines: number;
  precision: number | null;
  recall: number | null;
  codes: string[];
  reconciliation: string;
  status: string;
  /** pass^k: how many times the run was made (all must pass). */
  repeat: number;
}

const codesOf = (r: ImportReport): string[] => r.issues.map((i) => `${i.code}${i.cell ? ` @${i.cell}` : ""}`).sort();

function sameMultiset(want: readonly string[], got: readonly string[]): { missing: string[]; unexpected: string[] } {
  const pool = [...got];
  const missing: string[] = [];
  for (const w of want) {
    const i = pool.indexOf(w);
    if (i >= 0) pool.splice(i, 1);
    else missing.push(w);
  }
  return { missing, unexpected: pool };
}

/** Each produced line's signature with its included codes, from the report's receipts. */
function includedBySignature(report: ImportReport, tariffs: readonly ImportTariff[]): Map<string, string[][]> {
  const prov = new Map(report.result.lines.map((p) => [p.line_id, p.included]));
  const out = new Map<string, string[][]>();
  for (const t of tariffs) {
    for (const l of t.lines) {
      const sig = lineSignature(asExpected(t, l));
      out.set(sig, [...(out.get(sig) ?? []), [...(prov.get(l.id) ?? [])].sort()]);
    }
  }
  return out;
}

function checkLines(want: readonly GoldenLine[], report: ImportReport, tariffs: readonly ImportTariff[], failures: string[]): { precision: number; recall: number } {
  const score = scoreLines(want, tariffs);
  if (score.precision !== 1 || score.recall !== 1) {
    failures.push(`lines: precision ${score.precision.toFixed(3)}, recall ${score.recall.toFixed(3)}`);
    for (const m of score.missing.slice(0, 3)) failures.push(`  missing ${m.slice(0, 220)}`);
    for (const u of score.unexpected.slice(0, 3)) failures.push(`  unexpected ${u.slice(0, 220)}`);
  }
  const produced = includedBySignature(report, tariffs);
  for (const l of want) {
    const list = produced.get(lineSignature(l));
    const got = list?.shift();
    const expected = [...(l.included ?? [])].sort();
    if (got && got.join() !== expected.join()) failures.push(`included: ${l.carrier} ${JSON.stringify(l.origin)} → ${JSON.stringify(l.destination)} ${l.equipment ?? ""}: [${got}] ≠ [${expected}]`);
  }
  return { precision: score.precision, recall: score.recall };
}

/** G02's oracle: the carrier's "Changed Corridors" rows (Receipt · Delivery · Equipment · Charge · Previous · New · Delta) = our CHANGED rows. */
async function checkOracle(o: ChangedCorridorsOracle, file: Uint8Array, name: string, report: ImportReport, failures: string[]): Promise<void> {
  const read = await readRateFile({ name, bytes: file });
  const sheet = read.ok ? read.grid.sheets.find((s) => s.name === o.sheet) : undefined;
  if (!sheet) {
    failures.push(`oracle: no sheet '${o.sheet}'`);
    return;
  }
  const at = (s: GridSheet, row: number, col: number) => cellAt(s, row, col)?.text.trim() ?? "";
  const cols = new Map<string, number>();
  for (let c = 1; c <= sheet.colCount; c++) cols.set(normalizeHeader(at(sheet, o.header_row, c)), c);
  const col = (h: string) => cols.get(normalizeHeader(h)) ?? colNumber("ZZZ")!;
  const tab: string[] = [];
  for (let row = o.header_row + 1; row <= sheet.rowCount; row++) {
    if (at(sheet, row, 1) === "") continue;
    const v = (h: string) => at(sheet, row, col(h));
    const place = (t: string) => o.places[t] ?? `?${t}`;
    tab.push([place(v("Receipt")), place(v("Delivery")), o.equipment[v("Equipment")] ?? `?${v("Equipment")}`, o.charges[v("Charge")] ?? `?${v("Charge")}`,
      Dec.parse(v("Previous")).toString(), Dec.parse(v("New")).toString(), Dec.parse(v("Delta")).toString()].join(" | "));
  }
  const ours = report.diff.rows.flatMap((r) => (r.bucket !== "CHANGED" ? [`${r.bucket} ${r.key_text}`] : r.changes.map((c) =>
    [r.key.origin, r.key.destination, r.key.equipment, r.key.charge, c.old ?? "", c.new ?? "", c.delta ?? ""].join(" | "))));
  const d = sameMultiset(tab, ours);
  for (const m of d.missing) failures.push(`oracle: the Changed Corridors tab lists ${m}, our diff does not`);
  for (const u of d.unexpected) failures.push(`oracle: our diff has ${u}, the Changed Corridors tab does not`);
  if (tab.length === 0) failures.push("oracle: the Changed Corridors tab is empty");
}

async function runOnce(c: CaseFiles, run: GoldenRun): Promise<{ result: RunResult; report: ImportReport; tariffs: readonly ImportTariff[] }> {
  const e = c.expected;
  const failures: string[] = [];
  const m = parseMappingYaml(c.text(run.mapping));
  if (!m.ok) throw new Error(`${e.id} ${run.mapping}: ${m.issues.map((i) => i.message).join("; ")}`);
  const previous = run.previous ? (JSON.parse(c.text(run.previous)) as ImportTariff[]) : [];
  const bytes = c.bytes(run.file);
  const report = await importRateFile({ name: run.file, bytes }, m.mapping, {
    tenantId: e.tenant, asOf: e.as_of, catalog: run.catalog ?? e.catalog, previous,
    ...(run.reviewer?.valid_to ? { reviewerValidTo: run.reviewer.valid_to } : {}),
    ...(run.reviewer?.exclude_rows ? { excludeRows: run.reviewer.exclude_rows } : {}),
  });
  const x = run.expect;
  const codes = codesOf(report);
  const d = sameMultiset([...x.codes].sort(), codes);
  for (const code of d.missing) failures.push(`codes: planted ${code} was not raised`);
  for (const code of d.unexpected) failures.push(`codes: ${code} was raised and is not planted`);
  if (report.activation.status !== x.status) failures.push(`status: ${report.activation.status}, expected ${x.status}`);
  if (x.preview_status && report.preview?.activation.status !== x.preview_status) failures.push(`preview status: ${report.preview?.activation.status ?? "none"}, expected ${x.preview_status}`);
  const recon = JSON.stringify(report.reconciliation.tables);
  if (recon !== JSON.stringify(x.reconciliation)) failures.push(`reconciliation: ${recon} ≠ planted ${JSON.stringify(x.reconciliation)}`);
  if (report.reconciliation.tables.some((t) => !t.balanced)) failures.push("reconciliation: a table does not add up");
  if (x.diff_counts && JSON.stringify(report.diff.counts) !== JSON.stringify(x.diff_counts)) failures.push(`diff counts: ${JSON.stringify(report.diff.counts)} ≠ ${JSON.stringify(x.diff_counts)}`);
  const tariffs = report.preview ? report.preview.tariffs : report.result.tariffs;
  const produced = tariffs.reduce((n, t) => n + t.lines.length, 0);
  let score: { precision: number; recall: number } | null = null;
  if (x.lines === "none") {
    if (produced !== 0) failures.push(`lines: ${produced} produced, none expected`);
    score = { precision: 1, recall: 1 };
  } else if (x.lines !== "unscored") score = checkLines(x.lines === "canonical" ? e.lines : x.lines, report, tariffs, failures);
  if (e.oracle && e.oracle.run === run.name) await checkOracle(e.oracle, bytes, run.file, report, failures);
  const t = report.reconciliation.totals;
  return {
    report, tariffs,
    result: {
      sheet: e.id, run: run.name, pass: failures.length === 0, failures, lines: produced, precision: score?.precision ?? null, recall: score?.recall ?? null,
      repeat: run.repeat ?? 1, codes, status: report.preview ? `${report.activation.status} → ${report.preview.activation.status} with valid_to ${report.preview.valid_to}` : report.activation.status,
      reconciliation: `${report.reconciliation.tables.reduce((n, x) => n + x.data_rows, 0)} rows = ${t.mapped} mapped + ${t.skipped} skipped + ${t.rejected} rejected → ${t.lines} lines`,
    },
  };
}

/** Every run of one golden sheet (each `repeat` times, all must pass). */
export async function checkCase(c: CaseFiles): Promise<RunResult[]> {
  const out: RunResult[] = [];
  const seen = new Map<string, { codes: string[]; lines: string[] }>();
  for (const run of c.expected.runs) {
    let last: RunResult | null = null;
    const failures: string[] = [];
    for (let k = 0; k < (run.repeat ?? 1); k++) {
      const { result, tariffs } = await runOnce(c, run);
      const sigs = tariffs.flatMap((t) => t.lines.map((l) => lineSignature(asExpected(t, l)))).sort();
      if (run.same_as) {
        const other = seen.get(run.same_as);
        if (!other) failures.push(`same_as: no earlier run '${run.same_as}'`);
        else {
          if (other.codes.join("\n") !== result.codes.join("\n")) failures.push(`same_as: issues differ from '${run.same_as}'`);
          if (other.lines.join("\n") !== sigs.join("\n")) failures.push(`same_as: lines differ from '${run.same_as}'`);
        }
      }
      if (k === 0) seen.set(run.name, { codes: result.codes, lines: sigs });
      for (const f of result.failures) failures.push(run.repeat ? `run ${k + 1}/${run.repeat}: ${f}` : f);
      last = result;
    }
    out.push({ ...last!, pass: failures.length === 0, failures: [...new Set(failures)] });
  }
  return out;
}
