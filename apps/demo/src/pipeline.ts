/**
 * The pipeline section plays the m22 run station by station: a pulse travels Email → Model → Code → Guard →
 * Human and each station shows what it did in the run (from the trace, via heroFacts), then the verdict:
 * the demanded total struck against the quoted one. It runs on the hero's replay machine (replay.ts): the
 * final frame is the default, it autoplays once when in view, and never under reduced motion.
 */

export type PipelineKey = "email" | "model" | "code" | "guard" | "human" | "verdict";

export const PIPELINE_BEATS: { key: PipelineKey; actor: "untrusted" | "model" | "code" | "guard" | "human"; label: string; title: string }[] = [
  { key: "email", actor: "untrusted", label: "Email", title: "Untrusted input" },
  { key: "model", actor: "model", label: "Model", title: "Reads language only" },
  { key: "code", actor: "code", label: "Code", title: "Prices from the rate sheets" },
  { key: "guard", actor: "guard", label: "Guard", title: "Re-derives every line" },
  { key: "human", actor: "human", label: "Human", title: "Approves the reply" },
  { key: "verdict", actor: "code", label: "Verdict", title: "Demanded against quoted" },
];

/** One station's dwell while the run plays: six beats (the first shows at once), 3.75 s in all, under the
 *  hero's 4 s ceiling. */
export const PIPELINE_BEAT_MS = 750;
