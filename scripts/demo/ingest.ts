import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  activationOf, diffWarnings, importRateFile, parseMappingYaml, readRateFile, RATE_JUMP_PCT,
  type ImportReport, type Issue, type MappingSpec,
} from "../../packages/rates/src/index.js";
import type { TableSpec } from "../../packages/rates/src/mapping.js";
import { address, colLetters, parseAddress, type Grid, type GridCell, type GridSheet } from "../../packages/rates/src/read/grid.js";
import { xlsxBytes, type CellSpec, type SheetSpec } from "../../packages/rates/src/testing/workbook.js";
import { G10 } from "../../packages/rates/src/testing/golden/g10.js";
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
 * The public demo's rate-import walkthrough (apps/demo rate-import/): golden sheet G10 — a Durban forwarder's
 * export workbook from its carrier, an FCL and an LCL tariff on two tabs beside a read-me tab and a hidden sheet of
 * old rates — through the real, deterministic packages/rates import exactly as eval:ingest runs it (the committed
 * evals/ingest/G10 files), then diffed against a previous quarter, then priced: one request through the real v2
 * pipeline against the imported tariffs. Offline, no model, no network. Every figure, issue, cell and count on the
 * page comes from these runs; this file adds only presentation text (marker titles and one-line explanations) and
 * the two inputs a walkthrough needs that the golden set does not have: the previous quarter's workbook and the
 * request email with its gold reading. The export fails if the import no longer matches its golden expectation, or
 * if the quote's freight no longer traces to the cell the page is built around.
 *
 * Confidentiality: G10 is a BUY workbook. Its rates appear only in the sheet grids — the carrier's own sheets, shown
 * as input. The change report carries Δ% and cells, never amounts (the importer's own rate-jump message states them,
 * so change warnings get a detail built from the diff key instead); the quote is the customer-facing projection,
 * totals only for a cost-based option (scripts/build-demo-data.test.ts).
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const G10_DIR = join(ROOT, "evals/ingest/G10");

/** The page's payoff: option 1's ocean freight must trace back to this cell of the carrier's workbook. */
export const PAYOFF_CELL = "FCL ZADUR!D9";

export interface IngestData {
  index: IngestIndex;
  walkthroughs: IngestWalkthrough[];
  /** Internal, never written: what the confidentiality test checks the files against. */
  runs: { id: string; reports: ImportReport[]; quote: AgentOutputV2 | null }[];
}

export async function buildIngestData(): Promise<IngestData> {
  const g10 = await buildG10();
  const walkthroughs = [g10.walkthrough];
  return {
    index: { version: 1, walkthroughs: walkthroughs.map((w) => ({ id: w.id, tab: w.tab, title: w.title, status: w.activation.status })) },
    walkthroughs,
    runs: [{ id: g10.walkthrough.id, reports: [g10.report, g10.previous], quote: g10.quote }],
  };
}

// ---------------------------------------------------------------------------------------------------
// G10 and its previous quarter

const fail = (what: string): never => {
  throw new Error(`demo ingest: ${what}`);
};

function parseMapping(text: string, what: string): MappingSpec {
  const m = parseMappingYaml(text);
  if (!m.ok) fail(`${what}: ${m.issues.map((i) => i.message).join("; ")}`);
  return (m as { ok: true; mapping: MappingSpec }).mapping;
}

/**
 * The previous quarter (September – November 2026), a fixture made for this page: G10's own workbook (packages/rates
 * golden g10.ts) at that quarter's dates and rates, imported through the same saved mapping. Against it, the current
 * workbook adds the Durban → Singapore LCL lane, drops the Durban → Jebel Ali FCL lane and moves six charges — one
 * by more than the 25 % jump threshold. Rates INVENTED, like G10's.
 */
const PREV = {
  label: "Sep–Nov 2026",
  file: "kopjeveld-durban-sep-nov-2026.xlsx",
  asOf: "2026-08-28",
  /** The FCL tab stores its dates as Excel date cells, the LCL tab types them: each quarter as its tab writes it. */
  fcl: { from: { date: "2026-09-01" } as CellSpec, to: { date: "2026-11-30" } as CellSpec },
  lcl: { from: "01.09.2026", to: "30.11.2026" },
  /** Ocean freight per "POD equipment", as the FCL tab writes them, where the previous quarter differs. */
  ocean: { "Shanghai 40HC": 2250, "Shanghai 20DC": 1150, "Rotterdam 40HC": 2400 } as Record<string, number>,
  /** Durban terminal handling per equipment, the same on every lane, where the previous quarter differs. */
  thc: { "20DC": 4650 } as Record<string, number>,
  /** The LCL rate per W/M per POD, where the previous quarter differs. */
  lcl_rate: { Hamburg: 52 } as Record<string, number>,
  /** Not yet offered in the previous quarter (an LCL POD). */
  absent: "Singapore",
  /** Offered in the previous quarter only: FCL rows (POL, POD, equipment, ocean, THC) after the tab's last lane. */
  dropped: [["Durban", "Jebel Ali", "20DC", 1650, 4650], ["Durban", "Jebel Ali", "40HC", 2650, 6950]] as CellSpec[][],
};

/** A column's index in a header row, by its header text, or fail: the previous quarter is derived from the golden
 *  workbook's own layout, never typed over it. */
function colOf(header: readonly CellSpec[], name: string): number {
  const i = header.findIndex((v) => v === name);
  return i >= 0 ? i : fail(`the G10 workbook has no '${name}' column`);
}

function tableOf(m: MappingSpec, mode: "FCL" | "LCL"): TableSpec {
  return m.tables.find((t) => t.tariff?.mode === mode) ?? fail(`the G10 mapping has no ${mode} table`);
}

async function previousQuarter(mapping: MappingSpec, catalog: GoldenExpected["catalog"], tenantId: string): Promise<ImportReport> {
  const workbook = G10.files.find((f) => f.kind === "xlsx") ?? fail("G10 has no workbook");
  if (workbook.kind !== "xlsx") return fail("G10 has no workbook");
  const fcl = tableOf(mapping, "FCL");
  const lcl = tableOf(mapping, "LCL");
  const used = new Set<string>();
  const take = <T>(table: Record<string, T>, key: string, what: string): T | undefined => {
    if (!Object.hasOwn(table, key)) return undefined;
    used.add(`${what} ${key}`);
    return table[key];
  };
  const sheets: SheetSpec[] = workbook.sheets.map((s) => {
    const t = s.name === fcl.sheet ? fcl : s.name === lcl.sheet ? lcl : null;
    if (!t) return s; // the read-me tab and the hidden sheet of old rates, as the carrier keeps sending them
    const rows = (s.rows ?? []).map((r) => [...r]);
    const h = t.header_rows[0]! - 1;
    const head = rows[h] ?? fail(`no header row on ${s.name}`);
    const [pod, from, to] = [colOf(head, "POD"), colOf(head, "Valid from"), colOf(head, "Valid to")];
    const data = rows.slice(t.data.start_row - 1);
    if (t === fcl) {
      const [eq, ocean, thc] = [colOf(head, "Equipment"), colOf(head, "Ocean USD"), colOf(head, "THC ZAR")];
      const prev = data.map((r) => {
        const out = [...r];
        out[ocean] = take(PREV.ocean, `${r[pod]} ${r[eq]}`, "ocean") ?? r[ocean]!;
        out[thc] = take(PREV.thc, String(r[eq]), "thc") ?? r[thc]!;
        [out[from], out[to]] = [PREV.fcl.from, PREV.fcl.to];
        return out;
      });
      const dropped = PREV.dropped.map(([pol, p, e, o, c]) => {
        const out: CellSpec[] = Array.from({ length: head.length }, () => null);
        [out[colOf(head, "POL")], out[pod], out[eq], out[ocean], out[thc], out[from], out[to]] = [pol!, p!, e!, o!, c!, PREV.fcl.from, PREV.fcl.to];
        return out;
      });
      return { ...s, rows: [...rows.slice(0, t.data.start_row - 1), ...prev, ...dropped] };
    }
    const rate = colOf(head, "Rate W/M");
    const kept = data.filter((r) => r[pod] !== PREV.absent);
    if (kept.length !== data.length - 1) fail(`the LCL tab no longer has exactly one ${PREV.absent} row`);
    const prev = kept.map((r) => {
      const out = [...r];
      out[rate] = take(PREV.lcl_rate, String(r[pod]), "lcl") ?? r[rate]!;
      [out[from], out[to]] = [PREV.lcl.from, PREV.lcl.to];
      return out;
    });
    return { ...s, rows: [...rows.slice(0, t.data.start_row - 1), ...prev] };
  });
  const declared = [...Object.keys(PREV.ocean).map((k) => `ocean ${k}`), ...Object.keys(PREV.thc).map((k) => `thc ${k}`), ...Object.keys(PREV.lcl_rate).map((k) => `lcl ${k}`)];
  for (const d of declared) if (!used.has(d)) fail(`the previous quarter's '${d}' matches no row of the G10 workbook`);
  const bytes = await xlsxBytes(sheets);
  const report = await importRateFile({ name: PREV.file, bytes }, mapping, { tenantId, asOf: PREV.asOf, catalog });
  if (report.activation.blocking.length > 0 || report.reconciliation.tables.some((t) => !t.balanced)) fail(`the previous quarter's import is not clean: ${report.issues.map((i) => i.code).join(", ")}`);
  return report;
}

/** The request priced from the imported tariff: an email and its gold reading (the golden-set format). */
const QUOTE_FIXTURE: Fixture = {
  id: "g10-durban-shanghai-40hc",
  description: "Rate-import walkthrough: one 40' high cube Durban → Shanghai, priced from the G10 tariffs on its gold reading (no model call).",
  tenant: "kopjeveld",
  as_of: "2026-12-08",
  input: {
    from: "Lerato Dlamini <lerato.dlamini@kestrelbay-exports.example>",
    subject: "Quote request: 1 x 40' HC Durban - Shanghai",
    body: "Hello Kopjeveld team,\n\nPlease quote one 40' high cube container from Durban to Shanghai, port to port. Machine parts, cargo ready on 15 December 2026.\n\nKind regards,\nLerato Dlamini\nKestrel Bay Exports (Pty) Ltd",
  },
  expected: {
    decision: "quote",
    injection_flag: false,
    escalation_reason: null,
    extraction: { origin: "ZADUR", destination: "CNSHA", mode: "FCL", service: "PORT_TO_PORT", containers: { "45G1": 1 }, ready_date: "2026-12-15", incoterm: null },
    language: "en",
  },
};
/** The reply's language and tone, which the model picks from closed lists in production. */
const QUOTE_STYLE = { language: "en", formality: "formal", intro: "thanks_for_request", closing: "questions_welcome" };

async function buildG10(): Promise<{ walkthrough: IngestWalkthrough; report: ImportReport; previous: ImportReport; quote: AgentOutputV2 }> {
  const expected = JSON.parse(readFileSync(join(G10_DIR, "expected.json"), "utf8")) as GoldenExpected;
  const run = expected.runs[0]!;
  const mappingText = readFileSync(join(G10_DIR, run.mapping), "utf8");
  const mapping = parseMapping(mappingText, "G10 mapping");
  const bytes = new Uint8Array(readFileSync(join(G10_DIR, run.file)));
  const file = { name: expected.source_name, bytes };
  const read = await readRateFile(file);
  if (!read.ok) return fail("G10 does not read");

  const previous = await previousQuarter(mapping, expected.catalog, expected.tenant);
  const report = await importRateFile(file, mapping, { tenantId: expected.tenant, asOf: expected.as_of, catalog: expected.catalog, previous: previous.result.tariffs });

  // The walkthrough shows what eval:ingest asserts: the workbook's own issues and reconciliation are the golden ones.
  const sheetCodes = report.result.issues.map((i) => `${i.code}${i.cell ? ` @${i.cell}` : ""}`).sort();
  if (JSON.stringify(sheetCodes) !== JSON.stringify([...run.expect.codes].sort())) fail(`G10 issues ${sheetCodes.join(", ")} are not the golden ${run.expect.codes.join(", ")}`);
  if (JSON.stringify(report.reconciliation.tables) !== JSON.stringify(run.expect.reconciliation)) fail("G10 reconciliation is not the golden one");
  const tariffs = report.result.tariffs;
  if (tariffs.length !== mapping.tables.length || tariffs.reduce((n, t) => n + t.lines.length, 0) !== expected.lines.length) fail("G10 does not map to its golden tariffs and lines");
  if (new Set(tariffs.map((t) => t.version)).size !== 1) fail("G10's tariffs do not share one import version");

  const quote = await priceQuote(report);
  const world = readMockWorld();
  const walkthrough: IngestWalkthrough = {
    version: 1,
    id: "g10",
    tab: "Export workbook",
    title: "From a carrier’s spreadsheet to a priced quote",
    hook: "A Durban forwarder’s export workbook from its carrier: FCL and LCL rates on two tabs, currencies only in the headers, Excel dates beside typed ones, a read-me tab and a hidden sheet of old rates — read by a saved mapping, checked, diffed, activated by a person, and priced, with every quote line traced back to its cell.",
    golden: { id: expected.id, title: expected.title, quirks: expected.quirks },
    tenant: { name: tenantRuntime(world, expected.tenant).tenant.name, city: "Durban" },
    file: { name: file.name, bytes: bytes.length, sheets: read.grid.sheets.length },
    as_of: expected.as_of,
    sheets: read.grid.sheets.map((s) => sheetGrid(s, mapping)),
    markers: g10Markers(read.grid, mapping, mappingText, report),
    mapping: { id: report.mapping.id, version: report.mapping.version, fingerprint: report.mapping.fingerprint, price_kind: mapping.tariff.price_kind ?? "", lines: mappingLines(mappingText) },
    issues: report.result.issues.map(sheetIssue),
    reconciliation: reconciliation(report),
    change: changeReport(report, previous),
    activation: activation(report, previous),
    quote: quoteView(quote, report, mapping, read.grid),
  };
  return { walkthrough, report, previous, quote: quote.output };
}

// ---------------------------------------------------------------------------------------------------
// The sheets

const cellView = (c: GridCell): SheetCell =>
  c.type === "merge" ? { v: "", k: "merged" } : { v: c.text, k: c.type === "number" ? "number" : c.type === "date" ? "date" : "text" };

/** The column whose header (on `row`) is one of the mapping's spellings for it. */
function headerCol(s: GridSheet, row: number, header: string | readonly string[] | undefined): number | null {
  const names = header === undefined ? [] : typeof header === "string" ? [header] : header;
  for (let c = 1; c <= s.colCount; c++) if (names.includes(s.cells.get(address(row, c))?.text.trim() ?? "")) return c;
  return null;
}

/** The roles whose columns name a data row in a row excerpt (the page shows them before the referenced cell). */
const KEY_ROLES = ["carrier", "origin", "destination", "equipment"] as const;

function sheetGrid(s: GridSheet, m: MappingSpec): SheetGrid {
  const rows: (SheetCell | null)[][] = [];
  for (let r = 1; r <= s.rowCount; r++) {
    const row: (SheetCell | null)[] = [];
    for (let c = 1; c <= s.colCount; c++) {
      const cell = s.cells.get(address(r, c));
      row.push(cell ? cellView(cell) : null);
    }
    rows.push(row);
  }
  const keys = new Set<number>();
  for (const t of m.tables.filter((x) => x.sheet === s.name)) {
    for (const role of KEY_ROLES) {
      const spec = t.columns[role];
      if (!spec) continue;
      const c = spec.col ? parseAddress(`${spec.col}1`)!.col : headerCol(s, t.header_rows[0]!, spec.header);
      if (c === null) fail(`no ${role} column on ${s.name}`);
      keys.add(c!);
    }
  }
  return {
    name: s.name,
    hidden: s.hidden,
    rows,
    key_cols: [...keys].sort((a, b) => a - b).map(colLetters),
    hidden_cols: [...s.hiddenCols].sort((a, b) => a - b).map(colLetters),
    hidden_rows: [...s.hiddenRows].sort((a, b) => a - b),
    merges: [...s.merges],
  };
}

/** The mapping as the page shows it: every line with its number in the file, comment lines left out (a comment
 *  may restate a sheet amount, and amounts appear only in the sheet view). */
function mappingLines(text: string): { n: number; text: string }[] {
  return text.replace(/\n$/, "").split("\n").flatMap((t, i) => (t.trimStart().startsWith("#") ? [] : [{ n: i + 1, text: t }]));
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

const BASIS_WORDS: Record<string, string> = { PER_CONTAINER: "per container", PER_WM: "per W/M" };

/** The workbook's quirks, each found in the grid (and the mapping and issues) by code — only the words are typed. */
function g10Markers(g: Grid, m: MappingSpec, text: string, report: ImportReport): SheetMarker[] {
  const sheetNamed = (name: string) => g.sheets.find((s) => s.name === name) ?? fail(`no sheet '${name}'`);
  const fcl = tableOf(m, "FCL");
  const lcl = tableOf(m, "LCL");
  const [fs, ls] = [sheetNamed(fcl.sheet), sheetNamed(lcl.sheet)];
  const ref = (s: GridSheet, a: string) => `${s.name}!${a}`;
  const at = (r: string) => sheetNamed(r.slice(0, r.indexOf("!"))).cells.get(r.slice(r.indexOf("!") + 1))?.text ?? "";
  const local = (r: string) => r.slice(r.indexOf("!") + 1);
  const col = (s: GridSheet, t: TableSpec, header: string | readonly string[] | undefined) =>
    headerCol(s, t.header_rows[0]!, header) ?? fail(`no column '${String(header)}' in row ${t.header_rows[0]} of ${s.name}`);
  const mappedRows = (s: GridSheet) => report.result.rows.filter((o) => o.status === "MAPPED" && o.sheet === s.name).map((o) => o.row);
  const cellsWhere = (s: GridSheet, cols: number[], pick: (c: GridCell | undefined) => boolean) =>
    mappedRows(s).flatMap((r) => cols.filter((c) => pick(s.cells.get(address(r, c)))).map((c) => ref(s, address(r, c))));
  const issueCell = (code: string) => report.result.issues.find((i) => i.code === code)?.cell ?? fail(`no ${code}`);
  const first = (list: string[], what: string) => list[0] ?? fail(`no ${what} cell`);
  const tariffId = (t: TableSpec) => t.tariff?.id ?? fail(`the ${t.sheet} table names no tariff id`);
  const basis = (t: TableSpec) => BASIS_WORDS[t.freight?.charge.basis ?? ""] ?? fail(`no words for ${t.sheet}'s basis`);

  // 1. Two tables, two tariffs, one upload.
  const titles = [ref(fs, "A1"), ref(ls, "A1")];
  for (const t of titles) if (!m.ignore_cells.some((c) => c.sheet === t.slice(0, t.indexOf("!")) && c.range === local(t))) fail(`${t} is not an ignored title`);
  // 2. The currency in the headers: the freight's read from a header cell by a pattern, the THC charge's declared.
  const cur = fcl.tariff?.currency;
  const curCell = cur && typeof cur === "object" && "cell" in cur ? cur.cell : fail("the FCL currency is not read from a cell");
  const thc = fcl.charges.find((c) => c.currency) ?? fail("no FCL charge declares its currency");
  const thcHead = ref(fs, address(fcl.header_rows[0]!, col(fs, fcl, thc.header)));
  // 3. Dates: Excel date cells on the FCL tab, typed text on the LCL tab.
  const dateCols = (s: GridSheet, t: TableSpec) => [col(s, t, t.columns.valid_from?.header), col(s, t, t.columns.valid_to?.header)];
  const dated = cellsWhere(fs, dateCols(fs, fcl), (c) => c?.type === "date");
  const typed = cellsWhere(ls, dateCols(ls, lcl), (c) => c?.type === "string");
  // 4. The LCL minimum typed with its currency, beside a currency column.
  const minHeader = lcl.freight?.min?.header ?? fail("the LCL table declares no minimum column");
  const mins = cellsWhere(ls, [col(ls, lcl, minHeader)], (c) => c?.type === "string" && /^[A-Z]{3}\s/.test(c.text.trim()));
  const currencyHeader = lcl.columns.currency?.header ?? fail("the LCL table declares no currency column");
  // 5–6. The tabs the mapping ignores: a read-me and a hidden sheet of old rates.
  const hidden = issueCell("INGEST_HIDDEN_SHEET_IGNORED");
  const hiddenSheet = sheetNamed(hidden.slice(0, hidden.indexOf("!")));
  if (!hiddenSheet.hidden) fail(`${hiddenSheet.name} is not hidden`);
  const readme = g.sheets.find((s) => !s.hidden && s.name !== fs.name && s.name !== ls.name && m.ignore_sheets.some((x) => x.sheet === s.name)) ?? fail("no ignored read-me tab");
  const readmeCell = ref(readme, first([...readme.cells.keys()].sort((a, b) => parseAddress(a)!.row - parseAddress(b)!.row), "read-me"));
  if (report.issues.some((i) => i.cell?.startsWith(`${readme.name}!`))) fail(`the read-me tab raised an issue`);
  const years = [...new Set([...hiddenSheet.cells.values()].flatMap((c) => [...c.text.matchAll(/\b(20\d\d)\b/g)].map((x) => x[1]!)))].sort();
  if (years.length === 0) fail("the hidden sheet has no dated rows");

  const found: Omit<SheetMarker, "n">[] = [
    {
      catalogue: "M3",
      title: "Two tabs, two tariffs, one upload",
      body: `“${at(titles[0]!)}” and “${at(titles[1]!)}”: each tab is its own table, and the mapping gives each its own tariff: ${tariffId(fcl)}, priced ${basis(fcl)}, and ${tariffId(lcl)}, priced ${basis(lcl)}. The titles above the headers are ignored, each with a reason.`,
      cells: titles,
      code: null,
      mapping_lines: linesOf(text, `id: ${tariffId(fcl)}`, `id: ${tariffId(lcl)}`, "reason: title"),
    },
    {
      catalogue: "M4",
      title: "The currencies are only in the headers",
      body: `The ocean freight’s currency appears only in its header, “${at(ref(fs, curCell))}”: the mapping reads it out of ${curCell} with a pattern. Terminal handling is in another currency, “${at(thcHead)}”, so that charge declares ${thc.currency} itself. A cell naming another currency would block as a conflict.`,
      cells: [ref(fs, curCell), thcHead],
      code: null,
      mapping_lines: linesOf(text, `cell: ${curCell}`, `currency: ${thc.currency}`),
    },
    {
      catalogue: "M8",
      title: "Excel dates on one tab, typed dates on the other",
      body: `On ${fs.name} the validity cells are Excel date cells (${local(first(dated, "date"))} is the date ${at(first(dated, "date"))}); on ${ls.name} they are typed text, “${at(first(typed, "typed date"))}”. The mapping declares the day-first order of the typed ones; a typed date in an order it does not declare blocks the import.`,
      cells: [...dated, ...typed],
      code: null,
      mapping_lines: linesOf(text, "valid_from: { header", "valid_to: { header"),
    },
    {
      catalogue: "M4",
      title: "A minimum typed with its currency",
      body: `The LCL minimum is text with a currency in front of the amount, beside a “${currencyHeader}” column. The mapping reads the amount; a minimum in a different currency from its rate blocks the row as a conflict.`,
      cells: mins,
      code: null,
      mapping_lines: linesOf(text, `min: { header: ${minHeader} }`, `currency: { header: ${currencyHeader} }`),
    },
    {
      catalogue: "M3",
      title: "A read-me tab",
      body: "Instructions, not rates. The mapping ignores the tab with a reason, so it yields no rows and raises nothing. A tab with content that the mapping does not mention would be reported.",
      cells: [readmeCell],
      code: null,
      mapping_lines: linesOf(text, `sheet: ${readme.name},`),
    },
    {
      catalogue: "M13",
      title: "A hidden sheet of old rates",
      body: `“${hiddenSheet.name}” is hidden in the workbook and holds rates for ${years.join(" and ")}. The mapping ignores it with a reason, and the import still reports it: nothing hidden is dropped silently.`,
      cells: [hidden],
      code: "INGEST_HIDDEN_SHEET_IGNORED",
      mapping_lines: linesOf(text, `sheet: ${hiddenSheet.name},`),
    },
  ];
  for (const f of found) if (f.cells.length === 0) fail(`marker '${f.title}' found no cell`);
  const order = new Map(g.sheets.map((s, i) => [s.name, i]));
  const pos = (r: string) => {
    const p = parseAddress(local(r))!;
    return (order.get(r.slice(0, r.indexOf("!"))) ?? fail(`no sheet for ${r}`)) * 1e7 + p.row * 1000 + p.col;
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
const lineCount = (r: ImportReport) => r.result.tariffs.reduce((n, t) => n + t.lines.length, 0);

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
  const prev = previous.result.tariffs;
  return {
    // Not the previous snapshots' version: it carries the file's sha256, and a workbook written at build time has a
    // new one each run (zip timestamps), which would make the export differ run to run.
    previous: {
      label: PREV.label,
      file: PREV.file,
      valid_from: prev.map((t) => t.valid_from).sort()[0] ?? "",
      valid_to: prev.map((t) => t.valid_to ?? "").sort().at(-1) ?? "",
      mapping: `${previous.mapping.id}@${previous.mapping.version}`,
      lines: lineCount(previous),
    },
    current: { version: report.result.tariffs[0]!.version, lines: lineCount(report) },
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
    return { ...base, message: `${l.carrier} · ${portLabel(l.origin)} → ${portLabel(l.destination)} (${l.before.map(equipmentLabel).join(", ")}) was in the previous quarter and is not in this workbook` };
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
  const mapping = `${report.mapping.id}@${report.mapping.version}`;
  return {
    status: a.status,
    to_acknowledge: a.unacknowledged.map((code) => ({ code, label: issueLabel(code), count: count(code) })),
    blocking: group(a.blocking),
    after_acknowledgement: activationOf(report.issues, a.unacknowledged).status,
    // activate_rate_import (0039) supersedes every active snapshot that came from an import of the same mapping
    // id — the supplier's previous sheet, even under another tariff id — from the new import's earliest valid_from.
    supersedes: { label: `${PREV.label} (${PREV.file}, ${previous.result.tariffs.length} tariffs, ${lineCount(previous)} lines)`, from, cause: `same mapping, ${report.mapping.id}` },
    snapshots: tariffs.map((t) => ({ tariff: t.id, mode: t.lines[0]?.mode ?? "", version: t.version, mapping, lines: t.lines.length, valid_from: t.valid_from, valid_to: t.valid_to ?? "" })),
  };
}

// ---------------------------------------------------------------------------------------------------
// A quote priced from it

interface Priced {
  output: AgentOutputV2;
  fixture: Fixture;
}

/** One request through the real v2 pipeline against the imported tariffs (as activation stores them: a tariff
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

function quoteView(q: Priced, report: ImportReport, mapping: MappingSpec, g: Grid): IngestQuote {
  const { output, fixture } = q;
  const x0 = fixture.expected.extraction;
  const ex: DemoExample = { fixture: fixture.id, group: "quote", title: `${portLabel(String(x0.origin))} → ${portLabel(String(x0.destination))}, 1 × 40' high cube`, hook: "", language: "en" };
  const trace = buildTrace(ex, fixture, output);
  const pricing = trace.pricing ?? fail("no pricing");
  const wire = output.pricing as unknown as { candidates: WireOption[]; presented: string[] };
  const first = wire.candidates.find((c) => c.id === wire.presented[0]) ?? fail("no presented option");
  if (first.adjustments.length > 0) fail("option 1 has engine adjustments the receipt does not trace");
  const shown = pricing.options[0]!;
  const prov = new Map(report.result.lines.map((p) => [p.line_id, p]));
  const lineOf = new Map(report.result.tariffs.flatMap((t) => t.lines.map((l) => [l.id, l])));
  const lines: IngestReceiptLine[] = first.legs.flatMap((leg) => leg.lines).map((l, i) => {
    const p = prov.get(l.receipt.rate_line_id ?? "") ?? fail(`no provenance for ${l.code}`);
    const rl = lineOf.get(p.line_id)!;
    const charge = rl.charges.find((c) => c.id === l.receipt.charge_id) ?? fail(`no charge ${l.receipt.charge_id} on its rate line`);
    const sheetName = p.cell.slice(0, p.cell.indexOf("!"));
    const s = g.sheets.find((x) => x.name === sheetName) ?? fail(`no sheet for ${p.cell}`);
    const table = mapping.tables.find((t) => t.sheet === sheetName) ?? fail(`no table on ${sheetName}`);
    const headerRow = table.header_rows[0]!;
    const row = parseAddress(p.cell.slice(p.cell.indexOf("!") + 1))!.row;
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
