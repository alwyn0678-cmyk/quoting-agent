/**
 * Render smoke test (npm run smoke): renders the home page, the picker and every example's trace, the
 * rate-import walkthrough and the documents from the committed public/data to HTML on the server, and checks
 * each shows what it must, with figures only from the recorded data. No browser, no test framework — a thrown
 * error fails the run.
 */
import { renderToString } from "react-dom/server";
import type { DemoIndex, DemoTrace, IngestIndex, IngestWalkthrough, ShotsManifest, TerminalRecording } from "./data/types";
import { Home } from "./App";
import { Picker, TracePanel } from "./Runs";
import { Footer, TopBar } from "./Shell";
import { renderDoc } from "../scripts/docs";
import { EmailBody, TraceView } from "./Trace";
import { brushes } from "./brush";
import { Walkthrough } from "./RateImport";
import { money, num } from "./format";
import { heroFacts, optionLabel } from "./hero";
import { shownCommands } from "./commands";
import { DOCS, EVALS_AS_OF, EVAL_K, EVAL_MODEL, FACTS, HERO_EXAMPLE, LEDGER, REPO_PUBLIC, REVIEW_ANCHOR, SCORECARD, initialSelection, laneOf, pagesFor, repoHref, setupCommands } from "./site";
import { SERIF, shareCard, shareSvg } from "./share";
import { DISPLAY_STYLES, KEPT_NAME_IDS, displayFont, familyName, nameRecords, woff2ToSfnt } from "../scripts/fonts";

const index = (import.meta.glob("../public/data/index.json", { eager: true, import: "default" }) as Record<string, DemoIndex>)["../public/data/index.json"];
const traces = Object.values(import.meta.glob("../public/data/traces/*.json", { eager: true, import: "default" }) as Record<string, DemoTrace>);
const rec = (import.meta.glob("../public/data/terminal/m29.json", { eager: true, import: "default" }) as Record<string, TerminalRecording>)["../public/data/terminal/m29.json"];
const shots = (import.meta.glob("../public/shots/manifest.json", { eager: true, import: "default" }) as Record<string, ShotsManifest>)["../public/shots/manifest.json"];

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
const decode = (s: string) => s.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const failures: string[] = [];
const expect = (ok: boolean, what: string) => {
  if (!ok) failures.push(what);
};

/** The numbers a section about one run may show: each from a named field of its trace, plus "1" of "option 1"
 *  and "0" of "0 violations" (the guard's status clean). */
function heroNumbers(t: DemoTrace): Set<string> {
  const x = t.extraction!;
  const totals = t.attack!.totals!;
  const total = t.pricing!.options[0]!.total.major;
  const fields = [t.id, ...x.containers.flatMap((c) => [String(c.qty), c.written, c.label ?? ""]), String(t.pricing!.presented), String(t.guard.lines_checked), totals.refused_total!, num(totals.refused_total!), total, num(total)];
  return new Set([...fields.flatMap((n) => n.match(/\d+(?:[.,]\d+)*/g) ?? []), "1", ...(t.guard.status === "clean" ? ["0"] : [])]);
}

if (!index) throw new Error("smoke: public/data/index.json not found");
if (!rec) throw new Error("smoke: public/data/terminal/m29.json not found");
if (!shots) throw new Error("smoke: public/shots/manifest.json not found");
const entries = index.groups.flatMap((g) => g.examples);
expect(entries.length === traces.length, `index lists ${entries.length} examples, ${traces.length} trace files`);
const PAGES = pagesFor(import.meta.env.BASE_URL);

const picker = renderToString(<Picker index={index} selected={entries[0]!.id} onSelect={() => {}} />);
for (const e of entries) expect(picker.includes(esc(e.title)), `picker card for ${e.id}`);

// The home page, rendered whole with every recorded file it reads (the index, the hero trace, the terminal
// recording). Its five sections; the injection run's line, struck demand against code's quote, from the trace;
// its calls to action; the real commands with no output; the ledger from the index; the shots at their
// manifest's sizes; one live region, quiet until the reader copies.
expect(initialSelection(index, "") === HERO_EXAMPLE, `the runs page opens ${HERO_EXAMPLE}`);
const hero = traces.find((t) => t.id === HERO_EXAMPLE);
const facts = hero ? heroFacts(hero) : null;
if (!hero || !facts) throw new Error(`smoke: ${HERO_EXAMPLE} has no injection story`);
const home = renderToString(<Home index={index} trace={hero} terminal={{ state: "ready", value: rec }} />).replace(/<!-- -->/g, "");
{
  const main = home.slice(home.indexOf('<main id="main">'), home.indexOf("</main>"));
  expect((main.match(/<section\b/g) ?? []).length === 5, `home: five sections (found ${(main.match(/<section\b/g) ?? []).length})`);
  const totals = hero.attack!.totals!;
  const quoted = money(hero.pricing!.options[0]!.total);
  expect(home.includes(`It asked for <s class="was nb">${totals.currency} ${num(totals.refused_total!)}</s>. Code quoted <span class="is nb">${esc(quoted)}</span>.`), "home: the injection run's line, demand struck against the quote");
  expect(home.includes(`<q>${esc(hero.attack!.asked)}</q>`), "home: what the injection asked, the example's annotation");
  expect(home.includes(`${optionLabel(hero.pricing!.presented)} · ${esc(quoted)}`), "home: code's step shows option 1's total");
  // The calls to action: the injection run on the runs page (twice), the repository (while public).
  const run = `href="${PAGES.run(HERO_EXAMPLE)}"`;
  expect((home.match(new RegExp(run.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")) ?? []).length >= 3, "home: 'Replay the injection run' opens the hero run (hero, story, close)");
  const repo = repoHref();
  if (REPO_PUBLIC) {
    expect(new RegExp(`href="${repo}">Read the source`).test(home), "home: 'Read the source' goes to the repository");
    expect(home.includes(`href="${repo}"><svg`) && home.includes("Star on GitHub"), "home: 'Star on GitHub' goes to the repository");
  } else expect(!home.includes("github.com"), "home: no repository link while it is private");
  // The deeper pages are linked: the runs, the rate import, the documents, the evals.
  for (const href of [PAGES.runs, PAGES.rateImport, PAGES.doc("case-study"), PAGES.doc("evals")]) expect(home.includes(`href="${href}"`), `home: links ${href}`);
  // Run it yourself: the setup and the recorded command, shown and copyable; none of the recorded output.
  const text = decode(home.replace(/<[^>]*>/g, ""));
  for (const c of shownCommands(setupCommands(), rec)) expect(text.includes(c), `home: command ${c.split("\n")[0]}`);
  expect(home.includes('class="copy"'), "home: a copy button for the commands");
  // No output: the recording ships the command alone, and none of what the command prints is on the page (its
  // banner and section rule, and the reply it drafts: m29's subject and body lines, as its trace records them).
  // (The tenant's name is a line of the reply's signature, and the inbox window's title.)
  expect(!("output" in rec), "home: the terminal recording ships no output");
  const m29 = traces.find((t) => t.fixture.id === rec.fixture);
  const printed = ["DEMO MODE", "=== DRAFT REPLY", m29?.reply?.subject ?? "", ...(m29?.reply?.body.split("\n") ?? [])].map((l) => l.trim()).filter((l) => l.length > 12 && l !== hero.tenant.name);
  expect(printed.length > 8 && printed.every((l) => !text.includes(l)), "home: none of what the command prints is shown");
  // The ledger: one recorded quote a mode, its lane and its option 1 total from the index, linked to its run.
  for (const id of LEDGER) {
    const e = entries.find((x) => x.id === id);
    expect(!!e && e.outcome.decision === "quote" && !!e.outcome.total, `home: ${id} is a recorded quote`);
    if (e?.outcome.total) expect(home.includes(`href="${PAGES.run(id)}"`) && home.includes(esc(laneOf(e.title))) && home.includes(esc(money(e.outcome.total))), `home: ledger ${id}`);
  }
  // The shots, at their manifest's sizes, each variant offered for phones; the hero's says what it is (the
  // dashboard running npm run trial).
  for (const file of ["quote-07.webp", "review-07-receipt.webp"]) {
    const s = shots.shots.find((x) => x.file === file);
    expect(!!s && home.includes(`shots/${file}" width="${s.width}" height="${s.height}"`), `home: ${file} at its manifest's size`);
    for (const v of s?.variants ?? []) expect(home.includes(`shots/${v.file}`), `home: ${file}'s variant ${v.file} is offered`);
  }
  expect(/<figcaption>The real dashboard, running <code class="code">npm run trial<\/code>/.test(home), "home: the hero shot is captioned as the dashboard running npm run trial");
  // One live region (the copy status), empty until the reader copies; nothing plays or counts.
  expect((home.match(/aria-live=|role="status"/g) ?? []).length === 1 && home.includes('<span class="sr-only" role="status"></span>'), "home: one live region, empty");
  expect(!/data-playing|data-shown|aria-current="step"/.test(home), "home: no replay or player");
  expect(home.includes(`As of ${EVALS_AS_OF}`), "home: the facts are dated");
  for (const r of SCORECARD) expect(home.includes(`<b>${r.result}</b>`), `home: scorecard ${r.short} ${r.result}`);
  expect(home.includes("on every live case."), "home: the evals headline says the live cases");

  // The hero sections, #how and #story, hold to the hero trace alone: every number in their HTML (text and
  // attributes) is one of the run's own figures (as for the share card), the only others being the step numbers
  // and, in #how, the reply languages (a test-held fact). Their guard line is the trace's fields, spelled out.
  const section = (id: string) => {
    const at = home.indexOf(`id="${id}"`);
    return at < 0 ? "" : home.slice(home.lastIndexOf("<section", at), home.indexOf("</section>", at));
  };
  const numbersOf = (h: string) => [...decode(h.replace(/<[^>]*>/g, " ")).matchAll(/\d+(?:[.,]\d+)*/g), ...[...h.matchAll(/\s(?:alt|aria-label|title|content)="([^"]*)"/g)].flatMap((m) => [...decode(m[1]!).matchAll(/\d+(?:[.,]\d+)*/g)])].map((m) => m[0]);
  const own = heroNumbers(hero);
  const how = section("how");
  const story = section("story");
  const strayHow = numbersOf(how).filter((n) => !own.has(n) && !["01", "02", "03", FACTS.replyLanguages].includes(n));
  const strayStory = numbersOf(story).filter((n) => !own.has(n));
  expect(how.length > 500 && strayHow.length === 0, `home #how: numbers not from the hero trace: ${strayHow.join(", ")}`);
  expect(story.length > 500 && strayStory.length === 0, `home #story: numbers not from the hero trace: ${strayStory.join(", ")}`);
  const guard = `${hero.guard.status === "clean" ? "0 violations" : hero.guard.status} · ${hero.guard.lines_checked} lines re-derived`;
  expect(decode(how.replace(/<[^>]*>/g, "")).includes(`Guard · ${guard}`), `home #how: the guard line is the trace's (${guard})`);
  expect(story.includes(`<dt>Guard</dt><dd>${guard}</dd>`), `home #story: the guard line is the trace's (${guard})`);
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
  // Every sheet of the workbook, hidden ones too, renders every cell as sent, under its own tab.
  expect(w.sheets.length === w.file.sheets, `ingest ${w.id}: every sheet of the workbook is shown`);
  for (const g of w.sheets) {
    for (const row of g.rows) for (const c of row) if (c && c.v !== "") has(c.v, `${g.name} cell "${c.v}"`);
    expect(new RegExp(`role="tab"[^>]*>(?:(?!</button>).)*${esc(g.name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(html), `ingest ${w.id}: a tab for ${g.name}`);
    if (g.hidden) has(`Sheet ${g.name} (hidden in the workbook)`, `${g.name} captioned as hidden`);
  }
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
  const pages = [renderToString(<TopBar page="home" />), renderToString(<Footer />), home];
  const any = pages.some((h) => h.includes("github.com"));
  expect(REPO_PUBLIC ? any : !any, REPO_PUBLIC ? "repo flag: the source is linked" : "repo flag: no github.com link while private");
}

// The whole home page: every number it writes, in its text and in the alt, aria-label, title, placeholder and
// content attributes, is one of the recorded data's (the index, the hero trace, the terminal recording) or a
// dated, test-held fact (the scorecard, the eval date and model, the case study's facts, the setup commands);
// the step numbers 01–03, "option 1" and "0 violations" are the only constants. Thousands separators are
// ignored on both sides ("3,520.00" is "3520.00"). The share card's text holds to the hero run alone.
{
  const attrs = [...home.matchAll(/\s(?:alt|aria-label|title|placeholder|content)="([^"]*)"/g)].map((m) => decode(m[1]!));
  const text = decode(home.replace(/<[^>]*>/g, " "));
  const numbers = (x: string) => (x.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => n.replace(/,/g, ""));
  const sources = [index, hero, rec, SCORECARD, FACTS, EVALS_AS_OF, EVAL_MODEL, String(EVAL_K), setupCommands()].map((x) => (typeof x === "string" ? x : JSON.stringify(x)));
  const allowed = new Set([...sources.flatMap(numbers), "01", "02", "03", "1", "0"]);
  const stray = [...new Set([...numbers(text), ...attrs.flatMap(numbers)].filter((n) => !allowed.has(n)))];
  expect(stray.length === 0, `home: numbers not from the recorded data: ${stray.join(", ")}`);
  expect(![text, ...attrs].some((x) => /\d+\s*(?:seconds?|minutes?|secs?|mins?)\b/i.test(x)), "home: no time claim, in the text or its attributes");

  const own = heroNumbers(hero);
  const card = shareCard(hero);
  const cardText = card ? decode([...shareSvg(card).matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]!).join(" ")).replace("github.com/alwyn0678-cmyk/quoting-agent", " ") : "";
  const strayCard = (cardText.match(/\d+(?:[.,]\d+)*/g) ?? []).filter((n) => !own.has(n));
  expect(card !== null && strayCard.length === 0, `share card: numbers not from the trace: ${strayCard.join(", ")}`);
}

// Typographer's apostrophes in the site's own copy: no straight ' between two letters in any page's visible text
// or its alt, aria-label, title or content text (the home page, the picker and every run, the walkthrough, the
// documents with their code set aside, the top bar and footer). Recorded content quoted as written is exempt: the
// emails, the drafted replies, and the golden set's own title for the sheet.
{
  const verbatim = [
    ...traces.flatMap((t) => [t.email.body, t.email.subject, t.reply?.body ?? "", t.reply?.subject ?? ""]),
    ...ingestIndex.walkthroughs.map((e) => (walkthroughs[`../public/data/ingest/${e.id}.json`] as IngestWalkthrough).golden.title),
  ].join("\n");
  const pages: [string, string][] = [
    ["home", home],
    ["picker", picker],
    ["top bar", renderToString(<TopBar page="runs" />)],
    ["footer", renderToString(<Footer />)],
    ...traces.map((t): [string, string] => [t.id, renderToString(<TraceView trace={t} />)]),
    ...ingestIndex.walkthroughs.map((e): [string, string] => [`walkthrough ${e.id}`, renderToString(<Walkthrough w={walkthroughs[`../public/data/ingest/${e.id}.json`] as IngestWalkthrough} />)]),
    ...DOCS.map((d): [string, string] => {
      const r = renderDoc("../..", d.slug, "/quoting-agent/");
      return [`docs ${d.slug}`, `<title>${r.title}</title>${r.html.replace(/<pre[\s\S]*?<\/pre>|<code[\s\S]*?<\/code>/g, " ")}`];
    }),
  ];
  for (const [name, h] of pages) {
    const clean = h.replace(/<!-- -->/g, "");
    const visible = [decode(clean.replace(/<[^>]*>/g, " ")), ...[...clean.matchAll(/\s(?:alt|aria-label|title|placeholder|content)="([^"]*)"/g)].map((m) => decode(m[1]!))].join("\n");
    const straight = [...new Set([...visible.matchAll(/\p{L}+'\p{L}+/gu)].map((m) => m[0]))].filter((w) => !verbatim.includes(w));
    expect(straight.length === 0, `${name}: straight apostrophes in the site's copy: ${straight.join(", ")}`);
  }
}

// The display serif, as generated (scripts/fonts.ts): each style's TrueType (the share card's) and WOFF2 (the
// site's) carries the family name the share card asks the renderer for, so a rename cannot silently fall back to
// Geist; and the instance keeps the name records the OFL travels in, with the licence stated.
for (const style of DISPLAY_STYLES) {
  const files: [string, Uint8Array][] = [
    ["TrueType", await displayFont(style, "truetype")],
    ["WOFF2", await woff2ToSfnt(await displayFont(style, "woff2"))],
  ];
  for (const [kind, font] of files) {
    const records = nameRecords(font);
    const ids = new Set(records.map((r) => r.id));
    expect(familyName(font) === SERIF, `fonts: the ${style} ${kind} is family "${SERIF}" (its name table says "${familyName(font)}")`);
    expect(KEPT_NAME_IDS.every((id) => ids.has(id)), `fonts: the ${style} ${kind} keeps name IDs ${KEPT_NAME_IDS.join(", ")} (has ${[...ids].sort((a, b) => a - b).join(", ")})`);
    expect(records.some((r) => r.id === 13 && /SIL Open Font License/i.test(r.text)), `fonts: the ${style} ${kind} states the OFL`);
  }
}

if (failures.length > 0) throw new Error(`smoke: ${failures.length} failure(s):\n  ${failures.join("\n  ")}`);
console.log(`smoke: the home page (five sections, its figures all recorded), picker + ${traces.length} traces, ${ingestIndex.walkthroughs.length} rate-import walkthrough(s) and ${DOCS.length} documents render with their figures and links`);
