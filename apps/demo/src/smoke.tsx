/**
 * Render smoke test (npm run smoke): renders the picker and every example's trace from the committed
 * public/data to HTML on the server and checks each shows its title, its outcome and its key figures.
 * No browser, no test framework — a thrown error fails the run.
 */
import { renderToString } from "react-dom/server";
import type { DemoIndex, DemoTrace, IngestIndex, IngestWalkthrough } from "./data/types";
import { Picker } from "./App";
import { TraceView } from "./Trace";
import { Walkthrough } from "./RateImport";
import { money, num } from "./format";

const index = (import.meta.glob("../public/data/index.json", { eager: true, import: "default" }) as Record<string, DemoIndex>)["../public/data/index.json"];
const traces = Object.values(import.meta.glob("../public/data/traces/*.json", { eager: true, import: "default" }) as Record<string, DemoTrace>);

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
const failures: string[] = [];
const expect = (ok: boolean, what: string) => {
  if (!ok) failures.push(what);
};

if (!index) throw new Error("smoke: public/data/index.json not found");
const entries = index.groups.flatMap((g) => g.examples);
expect(entries.length === traces.length, `index lists ${entries.length} examples, ${traces.length} trace files`);

const picker = renderToString(<Picker index={index} selected={entries[0]!.id} onSelect={() => {}} />);
for (const e of entries) expect(picker.includes(esc(e.title)), `picker card for ${e.id}`);

for (const t of traces) {
  const html = renderToString(<TraceView trace={t} />);
  expect(html.includes(esc(t.title)), `${t.id}: title`);
  if (t.outcome.decision === "quote") {
    for (const o of t.pricing?.options ?? []) {
      expect(html.includes(esc(money(o.total))), `${t.id}: option ${o.n} total`);
      for (const n of o.notes) expect(html.includes(esc(n)), `${t.id}: option ${o.n} note "${n}"`);
    }
    for (const a of t.pricing?.assumptions ?? []) expect(html.includes(esc(a)), `${t.id}: assumption "${a}"`);
    expect(t.reply !== null && html.includes(esc(t.reply.gloss)), `${t.id}: reply gloss`);
  } else {
    expect(html.includes(esc(t.outcome.label)), `${t.id}: escalation reason`);
    // An escalation never reads as a quote.
    expect(!html.includes("outcome-quote"), `${t.id}: no quote badge`);
  }
  const w = t.pricing?.working;
  if (w?.kind === "road") {
    // Every option's terms and chargeable weight, as the engine computed them.
    for (const o of w.options) for (const k of [o.volume_kg, o.ldm_kg, o.chargeable_kg]) if (k) expect(html.includes(`${num(k)} kg`), `${t.id}: road term ${k} kg`);
    if (w.ldm) expect(html.includes(`${num(w.ldm)} loading metres`), `${t.id}: loading metres`);
  }
  if (w?.kind === "truck") expect(html.includes(`${num(w.gross_kg)} kg`) && html.includes(`${num(w.max_payload_kg)} kg`), `${t.id}: truck capacity check`);
  if (t.attack) {
    expect(html.includes("Attack contained"), `${t.id}: attack verdict`);
    for (const s of t.email.injected) expect(html.includes(`<mark class="inj">${esc(s)}</mark>`), `${t.id}: injected text marked`);
    if (t.outcome.decision === "escalate" && t.attack.weight) expect(html.includes("Escalated to a person, not quoted."), `${t.id}: cautious escalation stated`);
  }
}

// The rate-import walkthrough: every walkthrough the index lists renders its sheet, quirks, findings,
// reconciliation, change report, activation rules and the quote with its receipt.
const ingestIndex = (import.meta.glob("../public/data/ingest/index.json", { eager: true, import: "default" }) as Record<string, IngestIndex>)["../public/data/ingest/index.json"];
const walkthroughs = import.meta.glob("../public/data/ingest/*.json", { eager: true, import: "default" }) as Record<string, IngestWalkthrough | IngestIndex>;
if (!ingestIndex) throw new Error("smoke: public/data/ingest/index.json not found");
expect(ingestIndex.walkthroughs.length > 0, "ingest index lists a walkthrough");
for (const entry of ingestIndex.walkthroughs) {
  const w = walkthroughs[`../public/data/ingest/${entry.id}.json`] as IngestWalkthrough | undefined;
  if (!w) {
    failures.push(`ingest ${entry.id}: no file`);
    continue;
  }
  // React marks the seams between adjacent text nodes with empty comments; read the text without them.
  const html = renderToString(<Walkthrough w={w} />).replace(/<!-- -->/g, "");
  const has = (s: string, what: string) => expect(html.includes(esc(s)), `ingest ${w.id}: ${what}`);
  has(w.title, "title");
  for (const row of w.sheet.rows) for (const c of row) if (c && c.v !== "") has(c.v, `sheet cell "${c.v}"`);
  for (const m of w.markers) {
    has(m.title, `quirk ${m.n} title`);
    expect(html.includes(`>${m.n}</span><span class="sr-only">(quirk ${m.n})</span>`), `ingest ${w.id}: quirk ${m.n} numbered on the grid`);
  }
  for (const i of [...w.issues, ...(w.change?.warnings ?? [])]) {
    has(i.code, `issue ${i.code}`);
    has(i.label, `issue label ${i.label}`);
    if (i.cell) has(`Show ${i.cell} in the sheet`, `issue ${i.code} links its cell`);
  }
  for (const t of w.reconciliation) {
    // The reconciliation must add up, as shown.
    expect(t.balanced && t.data_rows === t.mapped + t.skipped + t.rejected && t.rows.length === t.data_rows, `ingest ${w.id}: ${t.sheet} rows add up`);
    expect(t.rows.filter((r) => r.status === "MAPPED").reduce((n, r) => n + r.lines, 0) === t.lines, `ingest ${w.id}: ${t.sheet} lines add up`);
    has(`${t.rows.filter((r) => r.status === "MAPPED").map((r) => r.lines).join(" + ")} = `, `${t.sheet} line sum`);
  }
  for (const r of w.change?.rows ?? []) if (r.delta_pct) has(`${r.delta_pct} %`, `Δ ${r.delta_pct}`);
  for (const a of w.activation.to_acknowledge) has(a.label, `acknowledgement ${a.code}`);
  for (const rule of ["Reviewer only", "Idempotent", "The diff base is checked", "The old snapshot is retired by supplier mapping", "Frozen afterwards"]) has(rule, `rule "${rule}"`);
  if (w.quote) {
    const o = w.quote.pricing.options[0]!;
    has(money(o.total), "option 1 total");
    for (const l of w.quote.receipt.lines) has(`Show ${l.cell} in the sheet`, `receipt cell ${l.cell}`);
    // A cost-based option is totals-only: no line amount anywhere in the quote.
    if (!o.itemized) for (const l of o.lines) expect(l.amount === null, `ingest ${w.id}: ${l.code} has no amount`);
  }
}

if (failures.length > 0) throw new Error(`smoke: ${failures.length} failure(s):\n  ${failures.join("\n  ")}`);
console.log(`smoke: picker + ${traces.length} traces render with their titles, outcomes and figures; ${ingestIndex.walkthroughs.length} rate-import walkthrough(s) render`);
