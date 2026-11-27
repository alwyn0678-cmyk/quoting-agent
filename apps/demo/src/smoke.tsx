/**
 * Render smoke test (npm run smoke): renders the picker and every example's trace from the committed
 * public/data to HTML on the server and checks each shows its title, its outcome and its key figures.
 * No browser, no test framework — a thrown error fails the run.
 */
import { renderToString } from "react-dom/server";
import type { DemoIndex, DemoTrace } from "./data/types";
import { Picker } from "./App";
import { TraceView } from "./Trace";
import { money } from "./format";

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
    for (const o of t.pricing?.options ?? []) expect(html.includes(esc(money(o.total))), `${t.id}: option ${o.n} total`);
    expect(t.reply !== null && html.includes(esc(t.reply.gloss)), `${t.id}: reply gloss`);
  } else {
    expect(html.includes(esc(t.outcome.label)), `${t.id}: escalation reason`);
  }
  if (t.attack) {
    expect(html.includes("Attack contained"), `${t.id}: attack verdict`);
    for (const s of t.email.injected) expect(html.includes(`<mark class="inj">${esc(s)}</mark>`), `${t.id}: injected text marked`);
  }
}

if (failures.length > 0) throw new Error(`smoke: ${failures.length} failure(s):\n  ${failures.join("\n  ")}`);
console.log(`smoke: picker + ${traces.length} traces render with their titles, outcomes and figures`);
