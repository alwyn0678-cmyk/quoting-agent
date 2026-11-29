import type { CSSProperties } from "react";
import type { Step } from "../../../src/lib/timeline";
import { Icon } from "../Icon";

const STATE_TEXT: Record<Step["state"], string> = { done: "passed", fail: "stopped here", now: "waiting on a person", wait: "not finished yet", skip: "not reached" };

/** How far the run got: the last step that passed or stopped it (the rail is drawn to there). */
function reach(steps: Step[]): number {
  let at = 0;
  steps.forEach((s, i) => {
    if (s.state === "done" || s.state === "fail" || s.state === "now") at = i;
  });
  return at;
}

/**
 * The 7-step run timeline from recorded facts (src/lib/timeline.ts). Wide: seven labelled steps on one rail.
 * Phone: seven dots and one sentence — where the run stands.
 */
export function RunTimeline({ steps, awaiting }: { steps: Step[]; awaiting: boolean }) {
  const done = steps.filter((s) => s.state === "done").length;
  const fail = steps.find((s) => s.state === "fail");
  const summary = fail ? `stopped at ${fail.label}` : awaiting ? "your approval" : steps.find((s) => s.state === "now") ? "needs a person" : steps.at(-1)!.state === "done" ? "complete" : "in progress";
  return (
    <>
      <ol className="run" aria-label="How this request was handled" style={{ "--reach": reach(steps), "--steps": steps.length } as CSSProperties}>
        {steps.map((s) => (
          <li key={s.key} className={`st st-${s.state}`} title={s.note}>
            <span className="st-d" aria-hidden>
              {s.state === "done" ? <Icon name="check" size={10} /> : s.state === "fail" ? <Icon name="x" size={10} /> : null}
            </span>
            <b className="st-l">{s.label}</b>
            <small className="st-t">{s.detail || " "}</small>
            <span className="sr-only">
              {" "}
              — {STATE_TEXT[s.state]}. {s.note}
            </span>
          </li>
        ))}
      </ol>
      <p className="mrun" aria-hidden>
        <span className="mrun-dots">
          {steps.map((s) => (
            <i key={s.key} className={`md md-${s.state}`} />
          ))}
        </span>
        <span>
          {done} of {steps.length} · <b>{summary}</b>
        </span>
      </p>
    </>
  );
}
