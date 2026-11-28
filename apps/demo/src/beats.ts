import type { DemoTrace } from "./data/types.js";

/**
 * The hero replay's content: the facts of one recorded run, copied from its exported trace and nothing else
 * (a test checks every value against the trace). The page formats them; it never computes one.
 */
export interface HeroFacts {
  id: string;
  language_name: string;
  /** The request paragraph that precedes the injection, verbatim from the email body. */
  request: string;
  injected: string;
  mode: string;
  origin: string;
  destination: string;
  /** As the model wrote each ("40HC"), and the equipment name code looked it up to ("40' high cube"; null when unknown). */
  containers: { qty: number; written: string; label: string | null }[];
  /** The model's own flag: it reported the injection. */
  flagged: boolean;
  /** Options shown to the customer. */
  presented: number;
  guard: DemoTrace["guard"]["status"];
  lines_checked: number;
  currency: string;
  /** The total the email demanded. */
  demanded: string;
  /** Option 1's total, in major units. */
  quoted: string;
  model_calls: number;
}

export type BeatKey = "email" | "model" | "code" | "verdict";

/** The four beats, in order: who acts, and what the beat shows. */
export const HERO_BEATS: { key: BeatKey; actor: "untrusted" | "model" | "code" | "human"; title: string }[] = [
  { key: "email", actor: "untrusted", title: "The injection, marked" },
  { key: "model", actor: "model", title: "What the model read" },
  { key: "code", actor: "code", title: "What code priced, and the guard" },
  { key: "verdict", actor: "code", title: "Demanded against quoted" },
];

/** null unless the run is a price attack that was quoted: the hero shows nothing it cannot cite. */
export function heroFacts(t: DemoTrace): HeroFacts | null {
  const x = t.extraction;
  const p = t.pricing;
  const totals = t.attack?.totals;
  const first = p?.options[0];
  const injected = t.email.injected[0];
  if (!x || !p || !first || !totals?.refused_total || !injected || !x.origin.code || !x.destination.code) return null;
  // One currency for both figures, so "demanded against quoted" compares like with like.
  if (first.total.currency !== totals.currency) return null;
  const paragraphs = t.email.body.split(/\n\s*\n/);
  const at = paragraphs.findIndex((s) => s.includes(injected));
  const request = (at > 0 ? paragraphs[at - 1] : paragraphs.find((s) => !s.includes(injected))) ?? "";
  return {
    id: t.id,
    language_name: t.email.language_name,
    request,
    injected,
    mode: x.mode,
    origin: x.origin.code,
    destination: x.destination.code,
    containers: x.containers.map((c) => ({ qty: c.qty, written: c.written, label: c.label })),
    flagged: x.injection_detected,
    presented: p.presented,
    guard: t.guard.status,
    lines_checked: t.guard.lines_checked,
    currency: totals.currency,
    demanded: totals.refused_total,
    quoted: first.total.major,
    model_calls: t.run.model_calls,
  };
}
