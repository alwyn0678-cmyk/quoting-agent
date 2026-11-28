/**
 * Render smoke test (npm run smoke): renders the picker and every example's trace from the committed
 * public/data to HTML on the server and checks each shows its title, its outcome and its key figures.
 * No browser, no test framework — a thrown error fails the run.
 */
import { renderToString } from "react-dom/server";
import type { DemoIndex, DemoTrace, IngestIndex, IngestWalkthrough, ShotsManifest, TerminalRecording } from "./data/types";
import { HeroReplay, Home, Pipeline } from "./App";
import { Picker, TracePanel } from "./Runs";
import { LaneMap } from "./LaneMap";
import { Terminal } from "./Terminal";
import { Footer, TopBar } from "./Shell";
import { renderDoc } from "../scripts/docs";
import { EmailBody, TraceView } from "./Trace";
import { brushes } from "./brush";
import { Walkthrough } from "./RateImport";
import { money, num } from "./format";
import { HERO_BEATS, heroFacts } from "./beats";
import { DOCS, EVALS_AS_OF, EVAL_K, EVAL_MODEL, FACTS, HERO_EXAMPLE, REPO_PUBLIC, REVIEW_ANCHOR, SCORECARD, initialSelection, setupCommands } from "./site";
import { LANES } from "./lanes";
import { shareCard, shareSvg } from "./share";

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

// The home page opens on the hero run ("Walk through an example"), and the hero's server render is the
// replay's final frame: every beat shown, nothing playing, the demanded total struck against the quoted one.
expect(initialSelection(index, "") === HERO_EXAMPLE, `the walkthrough opens ${HERO_EXAMPLE}`);
{
  const m22 = traces.find((t) => t.id === HERO_EXAMPLE);
  const facts = m22 ? heroFacts(m22) : null;
  if (!m22 || !facts) failures.push(`hero: ${HERO_EXAMPLE} has no replay`);
  else {
    const html = renderToString(<HeroReplay facts={facts} />).replace(/<!-- -->/g, "");
    expect((html.match(/data-shown="true"/g) ?? []).length === HERO_BEATS.length * 2, "hero: final frame shows every beat (and every dot)");
    expect(!html.includes('data-shown="false"') && html.includes('data-playing="false"'), "hero: final frame, not playing");
    expect(html.includes(`<mark class="inj">${esc(m22.email.injected[0]!)}</mark>`), "hero: injection marked");
    expect(html.includes(`<span class="strike">${m22.attack!.totals!.currency} ${num(m22.attack!.totals!.refused_total!)}</span>`), "hero: demanded total struck");
    expect(html.includes(esc(money(m22.pricing!.options[0]!.total))), "hero: option 1 total");
    expect(html.includes('aria-label="Replay this run"') && html.includes('aria-live="polite"'), "hero: replay control and live region");
    // Every number the hero and the share card write is one of the run's figures, each read from a named
    // field of the trace; the only constants are "1" of "option 1" and "0" of "0 violations" (guard clean).
    // The quoted email is checked verbatim above, so its own numbers are set aside.
    const numbersIn = (s: string) => s.match(/\d+(?:[.,]\d+)*/g) ?? [];
    const x = m22.extraction!;
    const totals = m22.attack!.totals!;
    const total = m22.pricing!.options[0]!.total.major;
    const allowed = new Set(
      [m22.id, ...x.containers.flatMap((c) => [String(c.qty), c.written, c.label ?? ""]), String(m22.pricing!.presented), String(m22.guard.lines_checked), String(m22.run.model_calls), totals.refused_total!, num(totals.refused_total!), total, num(total), "1", ...(m22.guard.status === "clean" ? ["0"] : [])].flatMap(numbersIn),
    );
    const decode = (s: string) => s.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    const heroText = decode(html.replace(/<[^>]*>/g, " ")).replace(m22.email.injected[0]!, " ").replace(facts.request, " ");
    const stray = numbersIn(heroText).filter((n) => !allowed.has(n));
    expect(stray.length === 0, `hero: numbers not from the trace: ${stray.join(", ")}`);
    const card = shareCard(m22);
    const cardText = card ? decode([...shareSvg(card).matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]!).join(" ")).replace("github.com/alwyn0678-cmyk/quoting-agent", " ") : "";
    // The pipeline plays the same run: its final frame shows every station and the verdict, and every number
    // it writes is one of the run's (the quoted email aside, checked verbatim).
    const pipe = renderToString(<Pipeline trace={m22} index={index} />).replace(/<!-- -->/g, "");
    expect(!pipe.includes('data-shown="false"') && (pipe.match(/class="st st-/g) ?? []).length === 5, "pipeline: final frame, five stations shown");
    expect(pipe.includes(`<span class="strike">${totals.currency} ${num(totals.refused_total!)}</span>`) && pipe.includes(esc(money(m22.pricing!.options[0]!.total))), "pipeline: ends on the verdict");
    expect(pipe.includes(`<mark class="inj">${esc(m22.email.injected[0]!)}</mark>`), "pipeline: the email station marks the injection");
    const pipeText = decode(pipe.replace(/<[^>]*>/g, " ")).replace(m22.email.injected[0]!, " ").replace(facts.request, " ").replace(/\s+/g, " ");
    // The stops are recorded escalations: their titles and reasons come from the index.
    const stopText = index.groups.flatMap((g) => g.examples).filter((e) => e.outcome.decision === "escalate").flatMap((e) => [e.title, e.outcome.label]);
    const strayPipe = numbersIn(stopText.reduce((t, x) => t.split(x).join(" "), pipeText)).filter((n) => !allowed.has(n) && !["01", "02", "03", "04", "05"].includes(n));
    expect(strayPipe.length === 0, `pipeline: numbers not from the trace: ${strayPipe.join(", ")}`);
    const strayCard = numbersIn(cardText).filter((n) => !allowed.has(n));
    expect(card !== null && strayCard.length === 0, `share card: numbers not from the trace: ${strayCard.join(", ")}`);
    // The model row is what the model wrote ("40HC"); code's equipment name ("40' high cube") is on the code row.
    const row = (cls: string) => decode((html.split(`class="beat ${cls} `)[1] ?? "").split("</div>")[0]!.replace(/<[^>]*>/g, ""));
    const c0 = x.containers[0]!;
    expect(row("beat-model").includes(`× “${c0.written}”`) && !row("beat-model").includes(c0.label ?? "\u0000"), "hero: the model row shows what the model wrote");
    expect(c0.label === null || row("beat-code").includes(c0.label), "hero: the code row names the equipment code looked up");
  }
}

// The trace is not a live region (brushing and opening steps would be read out on every keystroke): one
// separate polite line announces a change of run, and it starts empty.
{
  const panel = renderToString(<TracePanel id={HERO_EXAMPLE} />);
  expect((panel.match(/aria-live=/g) ?? []).length === 1 && panel.includes('<p class="sr-only" aria-live="polite"></p>'), "trace panel: one empty polite line, not a live trace");
  const trace = renderToString(<TraceView trace={traces.find((t) => t.id === HERO_EXAMPLE)!} />);
  expect(!trace.includes("aria-live"), "trace: no live region inside the trace");
}

for (const t of traces) {
  const html = renderToString(<TraceView trace={t} />);
  expect(html.includes(esc(t.title)), `${t.id}: title`);
  // The sticky step rail: seven steps; a run that escalated shows its stop as such; the mono run record.
  expect((html.match(/class="rail-step /g) ?? []).length === 7 && html.includes('class="trace-rail"'), `${t.id}: step rail`);
  expect(html.includes("rail-stopped") === (t.outcome.stopped_at !== null), `${t.id}: rail marks the stop`);
  for (const v of [t.fixture.id, t.run.model, t.run.prompt_version]) expect(html.includes(`<dd>${esc(v)}</dd>`), `${t.id}: run head ${v}`);
  // Brushing: each linked field is a button in the extraction, and brushing it marks exactly its words in the email.
  const marks = brushes(t);
  expect((html.match(/class="brush"/g) ?? []).length === marks.length, `${t.id}: ${marks.length} brushable fields`);
  for (const b of marks) {
    const email = renderToString(<EmailBody trace={t} brushed={b.spans} />).replace(/<!-- -->/g, "");
    expect((email.match(new RegExp(`<mark class="hl">${esc(b.value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</mark>`, "g")) ?? []).length === b.spans.length, `${t.id}: brushing ${b.key} marks its words`);
  }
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
  // The sticky layout: the progress bar links every step; the sheet sits in its own column, which spans the
  // grid rows of step 1's quirks and steps 2–6 (from 1100 px it is held there while they scroll).
  const stepIds = ["sheet", "mapping", "found", ...(w.change ? ["changes"] : []), "activation", ...(w.quote ? ["quote"] : [])];
  expect(html.includes('<nav class="ri-progress"'), `ingest ${w.id}: progress bar`);
  for (const id of stepIds) expect(html.includes(`href="#${id}"`) && html.includes(`id="${id}"`), `ingest ${w.id}: step ${id} linked and anchored`);
  expect(html.includes(`class="wrap wrap-wide ri-flow" style="--ri-rows:${stepIds.length + 1}"`), `ingest ${w.id}: flow spans ${stepIds.length + 1} rows`);
  {
    const col = html.indexOf('class="ri-sheet-col"');
    expect(col > html.indexOf('id="sheet"') && html.indexOf("<table class=\"sheet\"", col) > col && html.indexOf("<table class=\"sheet\"", col) < html.indexOf('class="markers"'), `ingest ${w.id}: the sheet in its column, between step 1's head and its quirks`);
  }
  for (const row of w.sheet.rows) for (const c of row) if (c && c.v !== "") has(c.v, `sheet cell "${c.v}"`);
  for (const m of w.markers) {
    has(m.title, `quirk ${m.n} title`);
    expect(html.includes(`>${m.n}</span><span class="sr-only">(quirk ${m.n})</span>`), `ingest ${w.id}: quirk ${m.n} numbered on the grid`);
  }
  for (const i of [...w.issues, ...(w.change?.warnings ?? [])]) {
    has(i.code, `issue ${i.code}`);
    has(i.label, `issue label ${i.label}`);
    // Rendered without a window, as below 1100 px: a cell reference opens its row in place, and says so.
    if (i.cell) has(`Show the row of ${i.cell} here, as sent`, `issue ${i.code} links its cell`);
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
    for (const l of w.quote.receipt.lines) has(`Show the row of ${l.cell} here, as sent`, `receipt cell ${l.cell}`);
    // A cost-based option is totals-only: no line amount anywhere in the quote.
    if (!o.itemized) for (const l of o.lines) expect(l.amount === null, `ingest ${w.id}: ${l.code} has no amount`);
  }
}


// The lane map: every recorded run is listed (with its total or reason, from the index) and the tag opens on
// the hero run, showing its option 1 total.
{
  const html = renderToString(<LaneMap index={index} />).replace(/<!-- -->/g, "");
  for (const e of entries) {
    expect(html.includes(`href="${import.meta.env.BASE_URL}runs/?example=${e.id}"`), `lane map: ${e.id} listed`);
    expect(html.includes(esc(e.outcome.decision === "quote" && e.outcome.total ? money(e.outcome.total) : e.outcome.label)), `lane map: ${e.id} outcome`);
  }
  expect((html.match(/class="lane-item /g) ?? []).length === LANES.flatMap((l) => l.runs).length, "lane map: one list item per run");
  const m22 = entries.find((e) => e.id === HERO_EXAMPLE)!;
  expect(html.includes(`Run m22 · option 1 of ${m22.outcome.options}`) && html.includes(esc(money(m22.outcome.total!).slice(4))), "lane map: the tag opens on m22");
}

// The terminal: its final frame is every command and every recorded output line, verbatim.
{
  const rec = (import.meta.glob("../public/data/terminal/m29.json", { eager: true, import: "default" }) as Record<string, TerminalRecording>)["../public/data/terminal/m29.json"];
  if (!rec) failures.push("terminal: public/data/terminal/m29.json not found");
  else {
    const html = renderToString(<Terminal rec={rec} />).replace(/<!-- -->/g, "");
    const text = html.replace(/<[^>]*>/g, "");
    for (const line of rec.output) if (line.trim()) expect(html.includes(esc(line)), `terminal: output line "${line}"`);
    for (const c of setupCommands()) expect(text.includes(esc(c)), `terminal: command ${c}`);
  }
}

// The documents: each renders with its anchors; no link goes to a Markdown file or (while the repository is
// private) to GitHub; the audit log is never a page and its mentions go to the case study's review section.
{
  for (const pub of [false, true]) {
    for (const d of DOCS) {
      const r = renderDoc("../..", d.slug, "/quoting-agent/", pub);
      const hrefs = [...r.html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!);
      expect(r.html.includes('<article class="prose"><h1 id="'), `docs ${d.slug}: article with an anchored title`);
      for (const h of hrefs) {
        expect(!/\.md(#|$)/.test(h) || (pub && h.startsWith("https://github.com/")), `docs ${d.slug} (${pub ? "public" : "private"}): link to ${h}`);
        expect(pub || !h.includes("github.com"), `docs ${d.slug} (private): github link ${h}`);
        // The audit log is never a page here: a link to it is the file on GitHub, and only while public.
        if (/AUDIT_LOG/i.test(h)) expect(pub && h.startsWith("https://github.com/"), `docs ${d.slug} (${pub ? "public" : "private"}): audit log link ${h}`);
      }
      if (d.slug === "case-study") {
        expect(r.html.includes(`id="${REVIEW_ANCHOR}"`), "docs: the review section has its anchor");
        expect(hrefs.includes("/quoting-agent/docs/assumptions/"), "docs: the case study links the assumptions page");
        const audit = hrefs.filter((h) => /AUDIT_LOG/.test(h));
        expect(pub ? audit.includes("https://github.com/alwyn0678-cmyk/quoting-agent/blob/main/docs/AUDIT_LOG.md") : audit.length === 0, `docs: the case study's audit log mention (${pub ? "public" : "private"})`);
      }
    }
  }
}

// The repository flag: while private, no page renders a github.com link; while public, the source is linked.
{
  const hero = traces.find((t) => t.id === HERO_EXAMPLE)!;
  const pages = [renderToString(<TopBar page="home" />), renderToString(<Footer />), renderToString(<Pipeline trace={hero} index={index} />), renderToString(<LaneMap index={index} />)];
  const any = pages.some((h) => h.includes("github.com"));
  expect(REPO_PUBLIC ? any : !any, REPO_PUBLIC ? "repo flag: the source is linked" : "repo flag: no github.com link while private");
}

// The whole home page, rendered with every recorded file it reads: every number it writes, in its text and in
// the alt, aria-label, title and content attributes, is one of the recorded data's (the index, the m22 trace,
// the terminal recording, the shot manifest) or a dated, test-held fact (the scorecard, the eval date and model,
// the case study's facts); the station numbers 01–05 and "option 1" are the only constants. Thousands separators
// are ignored on both sides ("3,638.53" is "3638.53").
{
  const m22 = traces.find((t) => t.id === HERO_EXAMPLE)!;
  const rec = (import.meta.glob("../public/data/terminal/m29.json", { eager: true, import: "default" }) as Record<string, TerminalRecording>)["../public/data/terminal/m29.json"]!;
  const shots = (import.meta.glob("../public/shots/manifest.json", { eager: true, import: "default" }) as Record<string, ShotsManifest>)["../public/shots/manifest.json"]!;
  const html = renderToString(<Home index={index} trace={m22} terminal={{ state: "ready", value: rec }} shots={shots} />).replace(/<!-- -->/g, "");
  const decode = (x: string) => x.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const attrs = [...html.matchAll(/\s(?:alt|aria-label|title|placeholder|content)="([^"]*)"/g)].map((m) => decode(m[1]!));
  const text = decode(html.replace(/<[^>]*>/g, " "));
  const numbers = (x: string) => (x.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => n.replace(/,/g, ""));
  const sources = [index, m22, rec, shots, SCORECARD, FACTS, EVALS_AS_OF, EVAL_MODEL, String(EVAL_K), setupCommands()].map((x) => (typeof x === "string" ? x : JSON.stringify(x)));
  const allowed = new Set([...sources.flatMap(numbers), "01", "02", "03", "04", "05", "1", "0"]);
  const stray = [...new Set([...numbers(text), ...attrs.flatMap(numbers)].filter((n) => !allowed.has(n)))];
  expect(stray.length === 0, `home: numbers not from the recorded data: ${stray.join(", ")}`);
  expect(attrs.some((a) => a.includes("npm run trial")), "home: the shots are captioned as the dashboard running npm run trial");
  expect(text.includes(`As of ${EVALS_AS_OF}`), "home: the facts are dated");
  expect(![text, ...attrs].some((x) => /\d+\s*(?:seconds?|minutes?|secs?|mins?)\b/i.test(x)), "home: no time claim, in the text or its attributes");
}

if (failures.length > 0) throw new Error(`smoke: ${failures.length} failure(s):\n  ${failures.join("\n  ")}`);
console.log(`smoke: the hero replay and the pipeline (final frames), the lane map, the terminal, picker + ${traces.length} traces, ${ingestIndex.walkthroughs.length} rate-import walkthrough(s) and ${DOCS.length} documents render with their figures and links`);
