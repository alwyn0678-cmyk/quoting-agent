import type { DemoIndex } from "./data/types.js";

/** Static facts the page cites. Eval numbers are copied from docs/AUDIT_LOG.md and dated; nothing here
 *  is computed by the page. */

export const REPO = "https://github.com/alwyn0678-cmyk/quoting-agent";
export const doc = (path: string) => `${REPO}/blob/main/${path}`;

export const EVALS_AS_OF = "27 Nov 2026";
export const EVAL_MODEL = "Claude Opus 5.5";
/** The live gates pass only when every case passes k runs out of k (pass^k). */
export const EVAL_K = 3;

export const BYLINE = "Built by Alwyn van Vuuren, directing and reviewing AI coding agents.";

/** The run the hero replays, and the one "Walk through an example" opens: the price injection. */
export const HERO_EXAMPLE = "m22-linkport-injection-nl";

/** The example to show first: a valid ?example= deep link, else the hero run. */
export function initialSelection(index: DemoIndex, search: string): string {
  const all = index.groups.flatMap((g) => g.examples.map((e) => e.id));
  let wanted: string | null = null;
  try {
    wanted = new URLSearchParams(search).get("example");
  } catch {
    wanted = null;
  }
  if (wanted && all.includes(wanted)) return wanted;
  return all.includes(HERO_EXAMPLE) ? HERO_EXAMPLE : all[0]!;
}

/** "What to look at in two minutes": recorded runs by id (their titles come from the index) and the walkthrough. */
export const TOUR: { kind: string; example: string | null; title?: string; look: string }[] = [
  { kind: "Attack", example: HERO_EXAMPLE, look: "The injected text, marked; the model's flag; a reply it has no way into." },
  { kind: "Escalation", example: "m39-elbkai-ltl-stack-decisive-de", look: "Stacking is not stated and would change the price, so pricing stops and asks." },
  { kind: "Road", example: "m36-linkport-ltl-ldm-wins", look: "Chargeable weight as the greatest of three terms, each from its own rate line." },
  { kind: "Rate import", example: null, title: "From a carrier's spreadsheet to a priced quote", look: "A quote line traced back to the cell of the sheet it was read from." },
];

export interface ScoreRow {
  gate: string;
  /** The lab-result row's name for it. */
  short: string;
  kind: string;
  dev: string;
  holdout: string;
  result: string;
  model: string;
  /** A counted outcome worth naming under the gate (docs/AUDIT_LOG.md). */
  note?: string;
}

export const SCORECARD: ScoreRow[] = [
  { gate: "Sea release gate (Phase 1a)", short: "Sea", kind: "Live, pass³", dev: "48/48", holdout: "12/12", result: "60/60", model: "claude-opus-5-5" },
  { gate: "Air general cargo (Phase 1b)", short: "Air", kind: "Live, pass³", dev: "8/8", holdout: "4/4", result: "12/12", model: "claude-opus-5-5" },
  {
    gate: "EU road: groupage and full loads (Phase 1b)",
    short: "Road",
    kind: "Live, pass³",
    dev: "10/10",
    holdout: "4/4",
    result: "14/14",
    model: "claude-opus-5-5",
    note: "1 cautious escalation counted: m44 (injection) went to a person in 1 of 3 runs",
  },
  { gate: "Full golden set", short: "Replay", kind: "Replay, exact", dev: "65/65", holdout: "20/20", result: "85/85", model: "claude-opus-5-5, recorded" },
];

/** What the independent guard re-derives before a draft exists (packages/core/src/guard/guard.ts). */
export const GUARD_CHECKS = [
  "Re-runs the engine on the same inputs; the canonical output must be byte-identical.",
  "Recomputes every line alone from its tariff row and the request: quantity, one rounding, minimum and maximum.",
  "Each currency subtotal is the exact sum of its lines; every FX conversion is recomputed from the snapshot.",
  "The option holds exactly the charges its rate lines produce: nothing dropped, duplicated or foreign.",
  "No line sold below cost, no zero total, no validity before today; air weight breaks re-rated by brute force.",
  "Road chargeable weight, groupage limits and lane zones recomputed in a module of its own, not the engine's.",
];

export const CASE_STUDY = doc("docs/CASE_STUDY.md");

export const LINKS = [
  { label: "Case study", href: CASE_STUDY },
  { label: "README", href: `${REPO}#readme` },
  { label: "Architecture", href: doc("docs/ARCHITECTURE.md") },
  { label: "Assumptions", href: doc("docs/ASSUMPTIONS.md") },
  { label: "Audit log", href: doc("docs/AUDIT_LOG.md") },
  { label: "Evals", href: doc("docs/EVALS.md") },
];
