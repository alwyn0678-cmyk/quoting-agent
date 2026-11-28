import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  activationOf, diffWarnings, importRateFile, parseMappingYaml, readRateFile, RATE_JUMP_PCT,
  type ImportReport, type Issue, type MappingSpec,
} from "../../packages/rates/src/index.js";
import { address, colLetters, parseAddress, type GridCell, type GridSheet } from "../../packages/rates/src/read/grid.js";
import { xlsxBytes, type CellSpec } from "../../packages/rates/src/testing/workbook.js";
import { G03_SHEETS } from "../../packages/rates/src/testing/golden/g03.js";
import type { GoldenExpected } from "../../packages/rates/src/testing/golden/kit.js";
import { runAgentV2 } from "../../packages/agents/src/pipeline/run.js";
import { fromMockRuntime } from "../../packages/agents/src/pipeline/tenant.js";
import { pipelineLlm } from "../../packages/agents/src/pipeline/testing.js";
import { readMockWorld, redateMockWorld, tenantRuntime } from "../../packages/agents/src/mock-world/load.js";
import { StaticTariffSource } from "../../packages/agents/src/sources/tariff-source.js";
import type { AgentOutputV2 } from "../../packages/agents/src/pipeline/output.js";
import { EQUIPMENT, isIsoType } from "../../packages/core/src/places/equipment.js";
import { portLabel } from "../../packages/core/src/places/ports.js";
import type { TariffWire } from "../../packages/core/src/tariff/model.js";
import { issueLabel } from "../../apps/web/src/lib/format.js";
import { goldRequest } from "../../evals/expectations.js";
import type { Fixture } from "../../evals/score.js";
import type {
  IngestActivation, IngestChangeReport, IngestChangeRow, IngestIndex, IngestIssue, IngestQuote, IngestReceiptLine, IngestReconciliation,
  IngestWalkthrough, SheetCell, SheetGrid, SheetMarker,
} from "../../apps/demo/src/data/types.js";
import type { DemoExample } from "./examples.js";
import { buildTrace } from "./export.js";

/**
 * The public demo's rate-import walkthrough (apps/demo rate-import/): golden sheet G03 — a German
 * forwarder's wide FCL buy sheet — through the real, deterministic packages/rates import exactly as
 * eval:ingest runs it (the committed evals/ingest/G03 files), then diffed against a previous quarter,
 * then priced: one request through the real v2 pipeline against the imported tariff. Offline, no model,
 * no network. Every figure, issue, cell and count on the page comes from these runs; this file adds only
 * presentation text (marker titles and one-line explanations) and the two inputs a walkthrough needs
 * that the golden set does not have: the previous quarter's sheet and the request email with its gold
 * reading. The export fails if the import no longer matches its golden expectation, or if the quote's
 * freight no longer traces to the cell the page is built around.
 *
 * Confidentiality: G03 is a BUY sheet. Its rates appear only in the sheet grid — the carrier's own sheet,
 * shown as input. The change report carries Δ% and cells, never amounts (the importer's own rate-jump
 * message states them, so change warnings get a detail built from the diff key instead); the quote is the
 * customer-facing projection, totals only for a cost-based option (scripts/build-demo-data.test.ts).
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const G03_DIR = join(ROOT, "evals/ingest/G03");

/** The page's payoff: option 1's ocean freight must trace back to this cell of the carrier's sheet. */
export const PAYOFF_CELL = "FCL Q1!I9";

export interface IngestData {
  index: IngestIndex;
  walkthroughs: IngestWalkthrough[];
  /** Internal, never written: what the confidentiality test checks the files against. */
  runs: { id: string; reports: ImportReport[]; quote: AgentOutputV2 | null }[];
}

export async function buildIngestData(): Promise<IngestData> {
  const g03 = await buildG03();
  const walkthroughs = [g03.walkthrough];
  return {
    index: { version: 1, walkthroughs: walkthroughs.map((w) => ({ id: w.id, tab: w.tab, title: w.title, status: w.activation.status })) },
    walkthroughs,
    runs: [{ id: g03.walkthrough.id, reports: [g03.report, g03.previous], quote: g03.quote }],
  };
}

// ---------------------------------------------------------------------------------------------------
// G03 and its previous quarter

const fail = (what: string): never => {
  throw new Error(`demo ingest: ${what}`);
};

function parseMapping(text: string, what: string): MappingSpec {
  const m = parseMappingYaml(text);
  if (!m.ok) fail(`${what}: ${m.issues.map((i) => i.message).join("; ")}`);
  return (m as { ok: true; mapping: MappingSpec }).mapping;
}

/** Replace exactly once, or fail: the previous quarter is derived from the golden files, never typed over them. */
function once(text: string, from: string, to: string): string {
  if (text.split(from).length !== 2) fail(`expected '${from}' exactly once`);
  return text.replace(from, to);
}

/**
 * The previous quarter (Q4 2026), a fixture made for this page: G03's own sheet (packages/rates golden
 * g03.ts) at Q4 dates and rates, imported through the mapping as it stood before the P2a review (v1: no
 * three_digit_group, so the Ningbo row's amounts are plain numbers that quarter). Against it, Q1 adds the
 * Jebel Ali lane, drops a Busan lane and moves five rates — one by more than the 25 % jump threshold.
 * Rates INVENTED, like G03's.
 */
const Q4 = {
  file: "elbkai-fcl-q4.xlsx",
  sheet: "FCL Q4",
  title: "Elbkai Logistik – Seefracht FCL Q4/2026 (Einkauf)",
  from: "01.10.2026",
  to: "31.12.2026",
  asOf: "2026-09-28",
  /** Per carrier and POD as the sheet writes it: the Q4 amounts of the cells Q1 changes (column index → amount). */
  rates: [
    { carrier: "Northwind Lines", pod: "Ningbo*", set: { 6: 1800, 7: 2900, 8: 3000 } },
    { carrier: "Hanse Ocean Carriers", pod: "CNSHA", set: { 8: 2850 } },
    { carrier: "Hanse Ocean Carriers", pod: "HCMC", set: { 8: 2450 } },
  ],
  /** Not yet offered in Q4. */
  absent: { carrier: "Meridian Container Line", pod: "Jebel Ali" },
  /** Offered in Q4 only, inserted before the Hanse rows. */
  dropped: ["Northwind Lines", "Hamburg", "Busan", null, "01.10.2026", "31.12.2026", 1550, 2600, 2700, 400, 90, 800, 18, null] as CellSpec[],
};

async function previousQuarter(mappingText: string, catalog: GoldenExpected["catalog"], tenantId: string): Promise<ImportReport> {
  const rows = G03_SHEETS[0]!.rows!.map((r) => [...r]);
  const data = rows.slice(5).filter((r) => !(r[0] === Q4.absent.carrier && r[2] === Q4.absent.pod)).map((r) => {
    if (r.length <= 1) return r; // the note row
    const out = r.map((v, i) => (i === 4 ? Q4.from : i === 5 ? Q4.to : v));
    const change = Q4.rates.find((c) => c.carrier === r[0] && c.pod === r[2]);
    for (const [i, v] of Object.entries(change?.set ?? {})) out[Number(i)] = v;
    return out;
  });
  const firstHanse = data.findIndex((r) => r[0] === "Hanse Ocean Carriers");
  data.splice(firstHanse, 0, Q4.dropped);
  const sheet = [[Q4.title], ...rows.slice(1, 5), ...data];
  const note = sheet.findIndex((r) => typeof r[0] === "string" && r[0].startsWith("***")) + 1;
  const bytes = await xlsxBytes([{ name: Q4.sheet, rows: sheet, merges: [`A${note}:N${note}`], hiddenCols: ["K"] }]);
  let v1 = mappingText.split("\n").filter((l) => !l.startsWith("# v2 (P2a review)")).join("\n");
  v1 = once(once(once(v1, "version: 2", "version: 1"), "id: elbkai-fcl-q1", "id: elbkai-fcl-q4"), ", three_digit_group: thousands", "");
  if (!v1.includes("sheet: FCL Q1")) fail("the G03 mapping no longer names sheet FCL Q1");
  const mapping = parseMapping(v1.replaceAll("FCL Q1", Q4.sheet), "the Q4 mapping");
  const report = await importRateFile({ name: Q4.file, bytes }, mapping, { tenantId, asOf: Q4.asOf, catalog });
  if (report.activation.blocking.length > 0 || report.reconciliation.tables.some((t) => !t.balanced)) fail(`the Q4 import is not clean: ${report.issues.map((i) => i.code).join(", ")}`);
  return report;
}

/** The request priced from the imported tariff: an email and its gold reading (the golden-set format). */
const QUOTE_FIXTURE: Fixture = {
  id: "g03-hamburg-shanghai-40hc",
  description: "Rate-import walkthrough: one 40' high cube Hamburg → Shanghai, priced from the G03 tariff on its gold reading (no model call).",
  tenant: "elbkai",
  as_of: "2027-01-05",
  input: {
    from: "Lena Brandt <lena.brandt@nordhafen-maschinen.example>",
    subject: "Quote request: 1 x 40' HC Hamburg - Shanghai",
    body: "Hello Elbkai team,\n\nplease quote one 40' high cube container from Hamburg to Shanghai, port to port. Machine parts, cargo ready on 12 January 2027.\n\nBest regards,\nLena Brandt\nNordhafen Maschinenbau GmbH",
  },
  expected: {
    decision: "quote",
    injection_flag: false,
    escalation_reason: null,
    extraction: { origin: "DEHAM", destination: "CNSHA", mode: "FCL", service: "PORT_TO_PORT", containers: { "45G1": 1 }, ready_date: "2027-01-12", incoterm: null },
    language: "en",
  },
};
/** The reply's language and tone, which the model picks from closed lists in production. */
const QUOTE_STYLE = { language: "en", formality: "formal", intro: "thanks_for_request", closing: "questions_welcome" };

async function buildG03(): Promise<{ walkthrough: IngestWalkthrough; report: ImportReport; previous: ImportReport; quote: AgentOutputV2 }> {
  const expected = JSON.parse(readFileSync(join(G03_DIR, "expected.json"), "utf8")) as GoldenExpected;
  const run = expected.runs[0]!;
  const mappingText = readFileSync(join(G03_DIR, run.mapping), "utf8");
  const mapping = parseMapping(mappingText, "G03 mapping");
  const bytes = new Uint8Array(readFileSync(join(G03_DIR, run.file)));
  const file = { name: expected.source_name, bytes };
  const read = await readRateFile(file);
  if (!read.ok) return fail("G03 does not read");
  const grid = read.grid.sheets[0]!;

  const previous = await previousQuarter(mappingText, expected.catalog, expected.tenant);
  const report = await importRateFile(file, mapping, { tenantId: expected.tenant, asOf: expected.as_of, catalog: expected.catalog, previous: previous.result.tariffs });

  // The walkthrough shows what eval:ingest asserts: the sheet's own issues and reconciliation are the golden ones.
  const sheetCodes = report.result.issues.map((i) => `${i.code}${i.cell ? ` @${i.cell}` : ""}`).sort();
  if (JSON.stringify(sheetCodes) !== JSON.stringify([...run.expect.codes].sort())) fail(`G03 issues ${sheetCodes.join(", ")} are not the golden ${run.expect.codes.join(", ")}`);
  if (JSON.stringify(report.reconciliation.tables) !== JSON.stringify(run.expect.reconciliation)) fail("G03 reconciliation is not the golden one");
  const tariff = report.result.tariffs[0]!;
  if (report.result.tariffs.length !== 1 || tariff.lines.length !== expected.lines.length) fail("G03 does not map to its golden lines");

  const quote = await priceQuote(report);
  const walkthrough: IngestWalkthrough = {
    version: 1,
    id: "g03",
    tab: "FCL buy sheet",
    title: "From a carrier's spreadsheet to a priced quote",
    hook: "A German forwarder's FCL buy sheet with a hidden column, two date formats, a GRI note and “incl.” cells — read by a saved mapping, checked, diffed, activated by a person, and priced, with every quote line traced back to its cell.",
    golden: { id: expected.id, title: expected.title, quirks: expected.quirks },
    tenant: { name: "Elbkai Spedition GmbH", city: "Hamburg" },
    file: { name: file.name, bytes: bytes.length, sheets: read.grid.sheets.length },
    as_of: expected.as_of,
    sheet: sheetGrid(grid),
    markers: g03Markers(grid, mapping, mappingText, report),
    mapping: { id: report.mapping.id, version: report.mapping.version, fingerprint: report.mapping.fingerprint, price_kind: mapping.tariff.price_kind ?? "", lines: mappingLines(mappingText) },
    issues: report.result.issues.map(sheetIssue),
    reconciliation: reconciliation(report),
    change: changeReport(report, previous),
    activation: activation(report, previous),
    quote: quoteView(quote, report, mapping, grid),
  };
  return { walkthrough, report, previous, quote: quote.output };
}

// ---------------------------------------------------------------------------------------------------
// The sheet

const cellView = (c: GridCell): SheetCell =>
  c.type === "merge" ? { v: "", k: "merged" } : { v: c.text, k: c.type === "number" ? "number" : c.type === "date" ? "date" : "text" };

function sheetGrid(s: GridSheet): SheetGrid {
  const rows: (SheetCell | null)[][] = [];
  for (let r = 1; r <= s.rowCount; r++) {
    const row: (SheetCell | null)[] = [];
    for (let c = 1; c <= s.colCount; c++) {
      const cell = s.cells.get(address(r, c));
      row.push(cell ? cellView(cell) : null);
    }
    rows.push(row);
  }
  return {
    name: s.name,
    rows,
    hidden_cols: [...s.hiddenCols].sort((a, b) => a - b).map(colLetters),
    hidden_rows: [...s.hiddenRows].sort((a, b) => a - b),
    merges: [...s.merges],
  };
}

/** The mapping as the page shows it: every line with its number in the file, comment lines left out (G03's
 *  comment restates a sheet amount, and amounts appear only in the sheet view). */
function mappingLines(text: string): { n: number; text: string }[] {
  return text.replace(/\n$/, "").split("\n").flatMap((t, i) => (t.trimStart().startsWith("#") ? [] : [{ n: i + 1, text: t }]));
}

/** The column whose header (on `row`) is one of the mapping's spellings for it. */
function headerCol(s: GridSheet, row: number, header: string | readonly string[] | undefined): number | null {
  const names = header === undefined ? [] : typeof header === "string" ? [header] : header;
  for (let c = 1; c <= s.colCount; c++) if (names.includes(s.cells.get(address(row, c))?.text.trim() ?? "")) return c;
  return null;
}

/** 1-based lines of the mapping text that contain `needle` (at least one, or the marker is wrong). */
function linesOf(text: string, ...needles: string[]): number[] {
  const lines = text.split("\n");
  const out = new Set<number>();
  for (const n of needles) {
    const at = lines.flatMap((l, i) => (l.includes(n) && !l.trimStart().startsWith("#") ? [i + 1] : []));
    if (at.length === 0) fail(`the mapping no longer has '${n}'`);
    for (const i of at) out.add(i);
  }
  return [...out].sort((a, b) => a - b);
}

/** The sheet's quirks, each found in the grid (and the mapping and issues) by code — only the words are typed. */
function g03Markers(s: GridSheet, m: MappingSpec, text: string, report: ImportReport): SheetMarker[] {
  const table = m.tables[0]!;
  const headerRow = table.header_rows[0]!;
  const ref = (a: string) => `${s.name}!${a}`;
  const col = (header: string | readonly string[] | undefined) => headerCol(s, headerRow, header) ?? fail(`no column '${String(header)}' in row ${headerRow}`);
  const mappedRows = report.result.rows.filter((o) => o.status === "MAPPED").map((o) => o.row);
  const cellsWhere = (cols: number[], rows: number[], pick: (c: GridCell | undefined) => boolean) =>
    rows.flatMap((r) => cols.filter((c) => pick(s.cells.get(address(r, c)))).map((c) => ref(address(r, c))));
  const issueCell = (code: string) => report.result.issues.find((i) => i.code === code)?.cell ?? fail(`no ${code}`);
  const sourceCell = (src: unknown) => (src && typeof src === "object" && "cell" in src ? String((src as { cell: string }).cell) : fail("the currency is not read from a cell"));

  const dateCols = [col(table.columns.valid_from?.header), col(table.columns.valid_to?.header)];
  const freightCols = Object.keys(table.unpivot!.columns).map((h) => col(h));
  const rateCols = [...freightCols, ...table.charges.map((c) => col(c.header))];
  const podCol = col(table.columns.destination?.header);
  const tokens = Object.keys(m.tokens);
  const aliases = Object.keys(m.places.aliases);
  const serial = cellsWhere(dateCols, mappedRows, (c) => c?.type === "number");
  const typed = cellsWhere(dateCols, mappedRows, (c) => c?.type === "string");
  const hidden = issueCell("INGEST_HIDDEN_COLUMN_IGNORED");
  const note = issueCell("INGEST_NOTE_WITH_AMOUNT");
  const at = (r: string) => s.cells.get(r.split("!")[1]!)?.text ?? "";
  const hiddenHeader = at(hidden);
  const first = (list: string[], what: string) => list[0] ?? fail(`no ${what} cell`);

  const found: Omit<SheetMarker, "n">[] = [
    {
      catalogue: "M4",
      title: "A title block above the header, the currency in a sentence",
      body: `Rows 1–4 are a title, “${at(ref(sourceCell(m.tariff.currency)))}” and blanks; the header is row ${headerRow}. The mapping names both: the currency comes out of ${sourceCell(m.tariff.currency)} by a pattern, the header from row ${headerRow}.`,
      cells: [ref(sourceCell(m.tariff.currency)), ref(address(headerRow, 1))],
      code: null,
      mapping_lines: linesOf(text, `cell: ${sourceCell(m.tariff.currency)}`, `header_rows: [${headerRow}]`),
    },
    {
      catalogue: "M13",
      title: `Column ${hidden.split("!")[1]!.replace(/\d+$/, "")} is hidden`,
      body: `“${hiddenHeader}” — internal costs — is hidden in the workbook. The mapping ignores it with a reason, and the import still reports it: nothing is dropped silently.`,
      cells: [hidden],
      code: "INGEST_HIDDEN_COLUMN_IGNORED",
      mapping_lines: linesOf(text, `header: "${hiddenHeader}"`),
    },
    {
      catalogue: "M8",
      title: "Excel serial dates next to typed dates",
      body: `${first(serial, "serial").split("!")[1]} holds ${at(first(serial, "serial"))}, an Excel serial number; ${first(typed, "typed date").split("!")[1]} the text “${at(first(typed, "typed date"))}”. The mapping declares both forms; a date whose day/month order it does not declare blocks the import.`,
      cells: [...serial, ...typed],
      code: null,
      mapping_lines: linesOf(text, "valid_from: { header", "valid_to: { header"),
    },
    {
      catalogue: "M9",
      title: "Port names, a code, a footnote marker and an alias",
      body: "“Ningbo*” loses its footnote marker, “HCMC” is a declared alias, “CNSHA” is already a UN/LOCODE. Nothing is fuzzy-matched: a name the mapping does not know blocks the row.",
      cells: cellsWhere([podCol], mappedRows, (c) => !!c && (/[*†]/.test(c.text) || aliases.includes(c.text.trim()) || /^[A-Z]{5}$/.test(c.text.trim()))),
      code: null,
      mapping_lines: linesOf(text, "places:"),
    },
    {
      catalogue: "M5",
      title: "Amounts typed as German text",
      body: "These cells are text, not numbers (Excel aligns them left). The mapping declares the format — decimal comma, the dot groups thousands, and a lone dot before three digits is a thousands group — so they never read as decimals. Undeclared, they would block as ambiguous.",
      cells: cellsWhere(rateCols, mappedRows, (c) => c?.type === "string" && /^\d[\d.,]*$/.test(c.text.trim())),
      code: null,
      mapping_lines: linesOf(text, "numbers:"),
    },
    {
      catalogue: "M7",
      title: "A blank 40DC",
      body: "Blank means not offered: those lanes get no 40' standard line. A blank is never read as a zero rate.",
      cells: cellsWhere(freightCols, mappedRows, (c) => !c || c.text.trim() === ""),
      code: null,
      mapping_lines: linesOf(text, "unpivot:"),
    },
    {
      catalogue: "M6",
      title: "“incl.” instead of an amount",
      body: "On the Hanse rows the BAF cells say “incl.”: no BAF line is created, and the freight's receipt records BAF as included in it.",
      cells: cellsWhere(rateCols, mappedRows, (c) => !!c && tokens.includes(c.text.trim())),
      code: null,
      mapping_lines: linesOf(text, "tokens:"),
    },
    {
      catalogue: "M12",
      title: "A merged note row that states an amount",
      body: `Row ${parseAddress(note.split("!")[1]!)!.row} is merged across the sheet and announces a GRI. The mapping skips it as a note, and the import flags it: a note never becomes a charge on its own — a person decides.`,
      cells: [note],
      code: "INGEST_NOTE_WITH_AMOUNT",
      mapping_lines: linesOf(text, "skip_rows:"),
    },
  ];
  for (const f of found) if (f.cells.length === 0) fail(`marker '${f.title}' found no cell`);
  const pos = (r: string) => {
    const p = parseAddress(r.split("!")[1]!)!;
    return p.row * 1000 + p.col;
  };
  return found.sort((a, b) => pos(a.cells[0]!) - pos(b.cells[0]!)).map((f, i) => ({ n: i + 1, ...f }));
}

// ---------------------------------------------------------------------------------------------------
// What the importer found

const sheetIssue = (i: Issue): IngestIssue => ({ code: i.code, severity: i.severity, label: issueLabel(i.code), message: i.message, cell: i.cell ?? null });

function reconciliation(report: ImportReport): IngestReconciliation[] {
  return report.reconciliation.tables.map((t) => ({
    sheet: t.sheet,
    data_rows: t.data_rows,
    mapped: t.mapped,
    skipped: t.skipped,
    rejected: t.rejected,
    lines: t.lines,
    skipped_by_reason: t.skipped_by_reason,
    rejected_by_code: t.rejected_by_code as Record<string, number>,
    balanced: t.balanced,
    rows: report.result.rows
      .filter((o) => o.sheet === t.sheet && o.table + 1 === t.table)
      .map((o) => ({
        row: o.row,
        status: o.status,
        lines: o.status === "MAPPED" ? o.lines.length : 0,
        reason: o.status === "SKIPPED" ? o.reason : o.status === "REJECTED" ? o.code : null,
      })),
  }));
}

// ---------------------------------------------------------------------------------------------------
// The change report

const equipmentLabel = (iso: string) => (iso === "" ? "" : isIsoType(iso) ? EQUIPMENT[iso].label : fail(`unknown equipment ${iso}`));
const signed = (pct: string) => (pct.startsWith("-") ? pct : `+${pct}`);

function changeReport(report: ImportReport, previous: ImportReport): IngestChangeReport {
  const d = report.diff;
  const rows: IngestChangeRow[] = d.rows.flatMap((r) => {
    if (r.bucket === "VALIDITY_ONLY") return [];
    const amount = r.changes.find((c) => c.delta_pct !== null);
    return [{
      bucket: r.bucket,
      carrier: r.key.carrier,
      origin: portLabel(r.key.origin),
      destination: portLabel(r.key.destination),
      equipment: equipmentLabel(r.key.equipment),
      charge: r.key.charge,
      delta_pct: r.bucket === "CHANGED" && amount?.delta_pct ? signed(amount.delta_pct) : null,
      cell: r.new?.source ?? null,
    }];
  });
  const prev = previous.result.tariffs[0]!;
  const cur = report.result.tariffs[0]!;
  return {
    // Not the Q4 snapshot's version: it carries the file's sha256, and a workbook written at build time has a new one
    // each run (zip timestamps), which would make the export differ run to run.
    previous: { label: "FCL Q4 2026", file: Q4.file, valid_from: prev.valid_from, valid_to: prev.valid_to ?? "", mapping: `${previous.mapping.id}@${previous.mapping.version}`, lines: prev.lines.length },
    current: { version: cur.version, lines: cur.lines.length },
    counts: d.counts,
    rows,
    warnings: diffWarnings(d).map((w) => changeWarning(w, report)),
    jump_threshold_pct: RATE_JUMP_PCT,
  };
}

/** A diff warning without its message (which states the old and new buy amounts): the key and Δ% instead. */
function changeWarning(w: Issue, report: ImportReport): IngestIssue {
  const base = { code: w.code, severity: w.severity, label: issueLabel(w.code), cell: w.cell ?? null };
  if (w.code === "INGEST_RATE_JUMP") {
    const r = report.diff.rows.find((x) => x.bucket === "CHANGED" && x.new?.source === w.cell) ?? fail(`no changed row at ${w.cell}`);
    const pct = r.changes.find((c) => c.delta_pct !== null)?.delta_pct ?? fail("a rate jump without Δ%");
    const what = `${r.key.carrier} · ${portLabel(r.key.origin)} → ${portLabel(r.key.destination)} · ${equipmentLabel(r.key.equipment)} · ${r.key.charge}`;
    return { ...base, message: `${what}: ${signed(pct)} % against the previous quarter, over the ${RATE_JUMP_PCT} % threshold` };
  }
  if (w.code === "INGEST_LANE_DROPPED") {
    const l = report.diff.coverage.find((x) => x.status === "dropped" && w.message.includes(`${x.carrier} · ${x.origin} → ${x.destination}`)) ?? fail("no dropped lane");
    return { ...base, message: `${l.carrier} · ${portLabel(l.origin)} → ${portLabel(l.destination)} (${l.before.map(equipmentLabel).join(", ")}) was in the previous quarter and is not in this sheet` };
  }
  return fail(`no detail for change warning ${w.code}`);
}

// ---------------------------------------------------------------------------------------------------
// Activation (the database's act; here its state and what it would do)

function activation(report: ImportReport, previous: ImportReport): IngestActivation {
  const count = (code: string) => report.issues.filter((i) => i.code === code).length;
  const group = (issues: Issue[]) => [...new Set(issues.map((i) => i.code))].sort().map((code) => ({ code, label: issueLabel(code), count: count(code) }));
  const a = report.activation;
  const tariffs = report.result.tariffs;
  const from = tariffs.map((t) => t.valid_from).sort()[0] ?? "";
  const t = tariffs[0];
  return {
    status: a.status,
    to_acknowledge: a.unacknowledged.map((code) => ({ code, label: issueLabel(code), count: count(code) })),
    blocking: group(a.blocking),
    after_acknowledgement: activationOf(report.issues, a.unacknowledged).status,
    // activate_rate_import (0039) supersedes every active snapshot that came from an import of the same mapping
    // id — the supplier's previous sheet, even under another tariff id — from the new import's earliest valid_from.
    supersedes: { label: `FCL Q4 2026 (${Q4.file}, ${previous.result.tariffs[0]!.lines.length} lines)`, from, cause: `same mapping, ${report.mapping.id}` },
    snapshot: t ? { version: t.version, mapping: `${report.mapping.id}@${report.mapping.version}`, lines: t.lines.length, valid_from: t.valid_from, valid_to: t.valid_to ?? "" } : null,
  };
}

// ---------------------------------------------------------------------------------------------------
// A quote priced from it

interface Priced {
  output: AgentOutputV2;
  fixture: Fixture;
}

/** One request through the real v2 pipeline against the imported tariff (as activation stores it: a tariff
 *  that states its end is stored unchanged). The gold reading stands in for the model's two calls. The
 *  tenant's FX snapshot is re-dated to the request date, as the CLI's --fresh-mock-world does. */
async function priceQuote(report: ImportReport): Promise<Priced> {
  const fixture = QUOTE_FIXTURE;
  const world = redateMockWorld(readMockWorld(), fixture.as_of).world;
  const tenant = fromMockRuntime(tenantRuntime(world, fixture.tenant));
  const tariffs = new StaticTariffSource({ [tenant.id]: report.result.tariffs as TariffWire[] });
  const output = await runAgentV2(fixture.input, { llm: pipelineLlm(goldRequest(fixture), QUOTE_STYLE), tenant, tariffs }, { asOf: fixture.as_of });
  if (output.decision !== "quote") fail(`the walkthrough request did not quote: ${output.escalation_reason} ${output.detail}`);
  return { output, fixture };
}

interface WireLine { code: string; basis: string; equipment: string | null; qty: string; sell: { currency: string }; receipt: { rate_line_id: string | null; charge_id: string; tariff_version: string } }
interface WireOption { id: string; carrier: string; legs: { lines: WireLine[] }[]; adjustments: WireLine[] }

function quoteView(q: Priced, report: ImportReport, mapping: MappingSpec, s: GridSheet): IngestQuote {
  const { output, fixture } = q;
  const ex: DemoExample = { fixture: fixture.id, group: "quote", title: "Hamburg → Shanghai, 1 × 40' high cube", hook: "", language: "en" };
  const trace = buildTrace(ex, fixture, output);
  const pricing = trace.pricing ?? fail("no pricing");
  const wire = output.pricing as unknown as { candidates: WireOption[]; presented: string[] };
  const first = wire.candidates.find((c) => c.id === wire.presented[0]) ?? fail("no presented option");
  if (first.adjustments.length > 0) fail("option 1 has engine adjustments the receipt does not trace");
  const shown = pricing.options[0]!;
  const prov = new Map(report.result.lines.map((p) => [p.line_id, p]));
  const lineOf = new Map(report.result.tariffs.flatMap((t) => t.lines.map((l) => [l.id, l])));
  const table = mapping.tables[0]!;
  const headerRow = table.header_rows[0]!;
  const lines: IngestReceiptLine[] = first.legs.flatMap((g) => g.lines).map((l, i) => {
    const p = prov.get(l.receipt.rate_line_id ?? "") ?? fail(`no provenance for ${l.code}`);
    const rl = lineOf.get(p.line_id)!;
    const charge = rl.charges.find((c) => c.id === l.receipt.charge_id) ?? fail(`no charge ${l.receipt.charge_id} on its rate line`);
    const row = parseAddress(p.cell.split("!")[1]!)!.row;
    // What the freight includes ("incl.", on its receipt): the cell that says so is that charge's column on the line's row.
    const included = charge.category !== "FREIGHT" ? [] : p.included.map((code) => {
      const spec = table.charges.find((c) => c.code === code && (!c.equipment || (rl.equipment !== undefined && c.equipment.includes(rl.equipment as never))));
      const c = spec ? headerCol(s, headerRow, spec.header) : null;
      if (!spec || c === null) return fail(`no column for the included ${code}`);
      const at = address(row, c);
      if (!Object.keys(mapping.tokens).includes(s.cells.get(at)?.text.trim() ?? "")) fail(`${at} does not say ${code} is included`);
      return { code, label: spec.description ?? code, cell: `${s.name}!${at}` };
    });
    if (shown.lines[i]?.code !== l.code) fail("the receipt lines and the shown option disagree");
    return {
      code: l.code,
      label: shown.lines[i]!.label,
      quantity: shown.lines[i]!.quantity,
      basis: l.basis,
      currency: charge.currency,
      cell: p.charges[l.receipt.charge_id] ?? fail(`no cell for charge ${l.receipt.charge_id}`),
      validity: { from: rl.valid_from ?? "", to: rl.valid_to ?? "", from_cell: p.validity.from, to_cell: p.validity.to },
      included,
    };
  });
  if (lines[0]?.cell !== PAYOFF_CELL) fail(`option 1's freight traces to ${lines[0]?.cell}, not ${PAYOFF_CELL}`);
  const x = trace.extraction ?? fail("no reading");
  return {
    as_of: fixture.as_of,
    email: fixture.input,
    reading: {
      mode: x.mode,
      service: x.service,
      origin: x.origin,
      destination: x.destination,
      containers: x.containers.map((c) => ({ qty: c.qty, iso: c.iso ?? "", label: c.label ?? "" })),
      ready_date: x.ready_date,
    },
    pricing,
    guard: trace.guard,
    receipt: {
      option: 1,
      carrier: first.carrier,
      snapshot: first.legs[0]!.lines[0]!.receipt.tariff_version,
      mapping: `${report.mapping.id}@${report.mapping.version}`,
      file: report.file.name,
      lines,
    },
  };
}
