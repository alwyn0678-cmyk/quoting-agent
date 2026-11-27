/** Static facts the page cites. Eval numbers are copied from docs/AUDIT_LOG.md and dated; nothing here
 *  is computed by the page. */

export const REPO = "https://github.com/alwyn0678-cmyk/quoting-agent";
export const doc = (path: string) => `${REPO}/blob/main/${path}`;

export const EVALS_AS_OF = "27 Nov 2026";
export const EVAL_MODEL = "Claude Opus 5.5";

export const PROOF = [
  { value: "60/60", label: "Sea release gate, live, pass³", sub: "held-out split 12/12" },
  { value: "12/12", label: "Air fixtures, live, pass³", sub: "dev 8/8 · held-out 4/4" },
  { value: "71/71", label: "Every recording replays exactly", sub: "dev 55 · held-out 16" },
] as const;

export interface ScoreRow {
  gate: string;
  kind: string;
  dev: string;
  holdout: string;
  result: string;
  model: string;
}

export const SCORECARD: ScoreRow[] = [
  { gate: "Sea release gate (Phase 1a)", kind: "Live, pass³", dev: "48/48", holdout: "12/12", result: "60/60", model: "claude-opus-5-5" },
  { gate: "Air general cargo (Phase 1b)", kind: "Live, pass³", dev: "8/8", holdout: "4/4", result: "12/12", model: "claude-opus-5-5" },
  { gate: "Full golden set", kind: "Replay, exact", dev: "55/55", holdout: "16/16", result: "71/71", model: "claude-opus-5-5, recorded" },
];

/** What the independent guard re-derives before a draft exists (packages/core/src/guard/guard.ts). */
export const GUARD_CHECKS = [
  "Re-runs the engine on the same inputs; the canonical output must be byte-identical.",
  "Recomputes every line alone from its tariff row and the request: quantity, one rounding, minimum and maximum.",
  "Each currency subtotal is the exact sum of its lines; every FX conversion is recomputed from the snapshot.",
  "The option holds exactly the charges its rate lines produce: nothing dropped, duplicated or foreign.",
  "No line sold below cost, no zero total, no validity before today; air weight breaks re-rated by brute force.",
];

export const LINKS = [
  { label: "README", href: `${REPO}#readme` },
  { label: "Architecture", href: doc("docs/ARCHITECTURE.md") },
  { label: "Assumptions", href: doc("docs/ASSUMPTIONS.md") },
  { label: "Audit log", href: doc("docs/AUDIT_LOG.md") },
  { label: "Evals", href: doc("docs/EVALS.md") },
];
