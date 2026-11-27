/**
 * Render smoke test (npm run smoke): renders the picker and every example's trace from the committed
 * public/data to HTML on the server and checks each shows its title, its outcome and its key figures.
 * No browser, no test framework — a thrown error fails the run.
 */
import { renderToString } from "react-dom/server";
import type { DemoIndex, DemoTrace } from "./data/types";
import { Picker } from "./App";
import { TraceView } from "./Trace";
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

if (failures.length > 0) throw new Error(`smoke: ${failures.length} failure(s):\n  ${failures.join("\n  ")}`);
console.log(`smoke: picker + ${traces.length} traces render with their titles, outcomes and figures`);
