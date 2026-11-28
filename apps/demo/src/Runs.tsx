import { useCallback, useEffect, useRef, useState } from "react";
import type { DemoIndex, DemoIndexEntry } from "./data/types";
import { useIndex, useTrace } from "./data/load";
import { Icon } from "./icons";
import { money } from "./format";
import { TraceView } from "./Trace";
import { initialSelection } from "./site";
import { Shell } from "./Shell";

/**
 * The recorded runs (runs/): pick an email, follow it through the pipeline. ?example=<id> deep-links a run;
 * the default is the hero run (m22). The trace is the same component the home page used to hold inline.
 */
export function RunsApp() {
  const index = useIndex();
  if (index.state === "error")
    return (
      <Shell page="runs">
        <p className="wrap load-error">The recorded runs could not be loaded ({index.message}).</p>
      </Shell>
    );
  if (index.state === "loading")
    return (
      <Shell page="runs">
        <p className="wrap loading" aria-live="polite">
          Loading recorded runs…
        </p>
      </Shell>
    );
  return <RunsPage index={index.value} />;
}

function RunsPage({ index }: { index: DemoIndex }) {
  const [selected, setSelected] = useState(() => initialSelection(index, typeof window === "undefined" ? "" : window.location.search));
  const traceRef = useRef<HTMLDivElement>(null);
  const select = useCallback((id: string) => {
    setSelected(id);
    try {
      const u = new URL(window.location.href);
      u.searchParams.set("example", id);
      window.history.replaceState(null, "", u);
    } catch {
      /* the URL is a convenience only */
    }
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (window.matchMedia?.("(max-width: 1279px)").matches) traceRef.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  }, []);
  return (
    <Shell page="runs">
      <section id="examples" className="runs" aria-labelledby="examples-title">
        <div className="wrap">
          <div className="page-head" data-enter>
            <p className="kicker">Recorded runs</p>
            <h1 id="examples-title">
              Pick an email. <span className="h1-dim">Follow it through the pipeline.</span>
            </h1>
            <p className="lede">
              {index.source.examples} requests from the golden set, replayed through the real pipeline on recorded model responses: the checks, pricing, guard and reply all run for
              real. Hover or focus a field the model read to see its words in the email. Every forwarder, carrier and rate here is fictional.
            </p>
          </div>
          <div className="examples-grid">
            <Picker index={index} selected={selected} onSelect={select} />
            <div className="trace-col" ref={traceRef}>
              <TracePanel id={selected} />
            </div>
          </div>
        </div>
      </section>
    </Shell>
  );
}

export function Picker({ index, selected, onSelect }: { index: DemoIndex; selected: string; onSelect: (id: string) => void }) {
  const ref = useRef<HTMLElement>(null);
  // Keep the selected card visible inside its scrolling list (vertical on desktop, a row on phones),
  // without moving the page itself.
  useEffect(() => {
    const card = ref.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    const row = card?.closest<HTMLElement>(".picker-list");
    const column = ref.current;
    if (!card || !row || !column) return;
    if (row.scrollWidth > row.clientWidth) {
      const left = card.getBoundingClientRect().left - row.getBoundingClientRect().left + row.scrollLeft;
      if (left < row.scrollLeft || left + card.offsetWidth > row.scrollLeft + row.clientWidth) row.scrollLeft = left - 16;
    }
    if (column.scrollHeight > column.clientHeight) {
      const top = card.getBoundingClientRect().top - column.getBoundingClientRect().top + column.scrollTop;
      if (top < column.scrollTop || top + card.offsetHeight > column.scrollTop + column.clientHeight) column.scrollTop = top - 60;
    }
  }, [selected]);
  return (
    <nav className="picker" aria-label="Example emails" ref={ref}>
      {index.groups.map((g) => (
        <section key={g.key} className="picker-group" aria-labelledby={`group-${g.key}`}>
          <h2 id={`group-${g.key}`} className="picker-title">
            {g.title} <span className="muted">{g.examples.length}</span>
          </h2>
          <p className="picker-blurb muted small">{g.blurb}</p>
          <ul className="picker-list">
            {g.examples.map((e) => (
              <li key={e.id}>
                <ExampleCard e={e} active={e.id === selected} onSelect={() => onSelect(e.id)} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </nav>
  );
}

function ExampleCard({ e, active, onSelect }: { e: DemoIndexEntry; active: boolean; onSelect: () => void }) {
  return (
    <button type="button" className={`card card-${e.group}`} aria-pressed={active} onClick={onSelect}>
      <span className="card-meta">
        <span className="mono">{e.language.toUpperCase()}</span>
        <span className="mono">{e.mode}</span>
        <span>{e.tenant}</span>
      </span>
      <span className="card-title">{e.title}</span>
      <span className="card-hook">{e.hook}</span>
      <span className={`card-outcome ${e.outcome.decision === "quote" ? "is-quote" : "is-escalate"}`}>
        <Icon name={e.outcome.decision === "quote" ? "check" : "stop"} size={14} />
        {e.outcome.decision === "quote" && e.outcome.total ? money(e.outcome.total) : e.outcome.label}
      </span>
    </button>
  );
}

/** The selected run. The trace itself is not a live region (brushing and opening steps change it on every
 *  keystroke); one polite line says which run is shown, and only when the reader picks another. */
export function TracePanel({ id }: { id: string }) {
  const t = useTrace(id);
  const ready = t.state === "ready" && t.value.id === id ? t.value : null;
  const [said, setSaid] = useState("");
  const first = useRef<string | null>(null);
  useEffect(() => {
    if (!ready) return;
    if (first.current === null) first.current = ready.id;
    else setSaid(`Showing run ${ready.title}`);
  }, [ready]);
  return (
    <div className="frame">
      <div className="frame-core" aria-busy={t.state === "loading"}>
        {ready ? <TraceView trace={ready} /> : t.state === "error" ? <p className="load-error">This run could not be loaded ({t.message}).</p> : <p className="loading">Loading the run…</p>}
      </div>
      <p className="sr-only" aria-live="polite">
        {said}
      </p>
    </div>
  );
}
