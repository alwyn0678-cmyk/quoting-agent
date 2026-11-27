/** Static facts the page cites. Eval numbers are copied from docs/AUDIT_LOG.md and dated; nothing here
 *  is computed by the page. */

export const REPO = "https://github.com/alwyn0678-cmyk/quoting-agent";
export const doc = (path: string) => `${REPO}/blob/main/${path}`;

export const EVALS_AS_OF = "27 Nov 2026";
export const EVAL_MODEL = "Claude Opus 5.5";

export const PROOF = [
  { value: "60/60", label: "Sea release gate, live, pass³", sub: "held-out 12/12" },
  { value: "12/12", label: "Air general cargo, live, pass³", sub: "held-out 4/4" },
  { value: "14/14", label: "EU road, live, pass³", sub: "held-out 4/4" },
  { value: "85/85", label: "Every recording replays exactly", sub: "dev 65 · held-out 20" },
] as const;

export interface ScoreRow {
  gate: string;
  kind: string;
  dev: string;
  holdout: string;
  result: string;
  model: string;
  /** A counted outcome worth naming under the gate (docs/AUDIT_LOG.md). */
  note?: string;
}

export const SCORECARD: ScoreRow[] = [
  { gate: "Sea release gate (Phase 1a)", kind: "Live, pass³", dev: "48/48", holdout: "12/12", result: "60/60", model: "claude-opus-5-5" },
  { gate: "Air general cargo (Phase 1b)", kind: "Live, pass³", dev: "8/8", holdout: "4/4", result: "12/12", model: "claude-opus-5-5" },
  {
    gate: "EU road: groupage and full loads (Phase 1b)",
    kind: "Live, pass³",
    dev: "10/10",
    holdout: "4/4",
    result: "14/14",
    model: "claude-opus-5-5",
    note: "1 cautious escalation counted: m44 (injection) went to a person in 1 of 3 runs",
  },
  { gate: "Full golden set", kind: "Replay, exact", dev: "65/65", holdout: "20/20", result: "85/85", model: "claude-opus-5-5, recorded" },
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

export const LINKS = [
  { label: "README", href: `${REPO}#readme` },
  { label: "Architecture", href: doc("docs/ARCHITECTURE.md") },
  { label: "Assumptions", href: doc("docs/ASSUMPTIONS.md") },
  { label: "Audit log", href: doc("docs/AUDIT_LOG.md") },
  { label: "Evals", href: doc("docs/EVALS.md") },
];
