import { useCallback, useEffect, useId, useReducer, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import type { DemoIndex, DemoIndexEntry } from "./data/types";
import { useIndex, useTrace } from "./data/load";
import { Icon } from "./icons";
import { money, num } from "./format";
import { TraceView } from "./Trace";
import { HERO_BEATS, heroFacts, type HeroFacts } from "./beats";
import { AUTOPLAY_RATIO, BEAT_MS, autoplayReady, initialReplay, replay, type ReplayEvent } from "./replay";
import { BYLINE, CASE_STUDY, EVALS_AS_OF, EVAL_K, EVAL_MODEL, HERO_EXAMPLE, LINKS, REPO, SCORECARD, TOUR, doc, initialSelection } from "./site";
import { RATE_IMPORT, Shell } from "./Shell";

export function App() {
  const index = useIndex();
  if (index.state === "error") return <Shell page="home"><p className="wrap load-error">The recorded runs could not be loaded ({index.message}).</p></Shell>;
  if (index.state === "loading") return <Shell page="home"><p className="wrap loading" aria-live="polite">Loading recorded runs…</p></Shell>;
  return <Page index={index.value} />;
}

function Page({ index }: { index: DemoIndex }) {
  const [selected, setSelected] = useState(() => initialSelection(index, typeof window === "undefined" ? "" : window.location.search));
  const examplesRef = useRef<HTMLElement>(null);
  const traceRef = useRef<HTMLDivElement>(null);

  const select = useCallback((id: string, scroll: "trace" | "section" | null) => {
    setSelected(id);
    try {
      const u = new URL(window.location.href);
      u.searchParams.set("example", id);
      window.history.replaceState(null, "", u);
    } catch {
      /* the URL is a convenience only */
    }
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const target = scroll === "section" ? examplesRef.current : scroll === "trace" && window.matchMedia?.("(max-width: 1279px)").matches ? traceRef.current : null;
    target?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  }, []);

  return (
    <Shell page="home">
      <Hero index={index} onOpen={(id) => select(id, "section")} />
      <Tour index={index} onOpen={(id) => select(id, "section")} />
      <section id="examples" ref={examplesRef} className="section examples" aria-labelledby="examples-title">
        <div className="wrap">
          <div className="section-head">
            <p className="eyebrow">Recorded runs</p>
            <h2 id="examples-title">Pick an email. Follow it through the pipeline.</h2>
            <p className="lede">
              {index.source.examples} requests from the golden set, replayed through the real pipeline on recorded model responses: the checks, pricing, guard and reply all run for
              real. Every forwarder, carrier and rate here is fictional.
            </p>
          </div>
          <div className="examples-grid">
            <Picker index={index} selected={selected} onSelect={(id) => select(id, "trace")} />
            <div className="trace-col" ref={traceRef}>
              <TracePanel id={selected} />
            </div>
          </div>
        </div>
      </section>
      <HowItWorks />
    </Shell>
  );
}

function Hero({ index, onOpen }: { index: DemoIndex; onOpen: (id: string) => void }) {
  const sample = useTrace(index.groups.some((g) => g.examples.some((e) => e.id === HERO_EXAMPLE)) ? HERO_EXAMPLE : null);
  const facts = sample.state === "ready" ? heroFacts(sample.value) : null;
  const walk = (e: MouseEvent) => {
    e.preventDefault();
    onOpen(HERO_EXAMPLE);
  };
  return (
    <section className="hero" aria-labelledby="hero-title">
      <div className="wrap hero-grid">
        <div className="hero-head" data-enter>
          <p className="eyebrow">Open-source freight quoting agent</p>
          <h1 id="hero-title">
            An AI agent that quotes freight. <span className="h1-quiet">The model reads, code prices.</span>
          </h1>
          <p className="lede">
            QuoteAgent turns an inbound quote request into a structured shipment, prices it from the forwarder's own rates for ocean FCL/LCL, air and EU road, and drafts a reply a
            person approves. No sentence or number the customer reads is written by the model.
          </p>
        </div>
        <div className="hero-visual" data-enter>
          {facts ? <HeroReplay facts={facts} onOpen={() => onOpen(facts.id)} /> : <div className="frame hero-card-skeleton" aria-hidden="true" />}
        </div>
        <div className="hero-rest" data-enter>
          <div className="hero-actions">
            <a className="button button-primary" href={`?example=${HERO_EXAMPLE}#examples`} onClick={walk}>
              Walk through an example
              <span className="button-icon" aria-hidden="true">
                <Icon name="arrow" size={16} />
              </span>
            </a>
            <a className="button button-secondary" href={REPO}>
              <Icon name="github" size={17} />
              Read the source
            </a>
          </div>
          <a className="hero-link" href={RATE_IMPORT}>
            <span className="hero-link-tag">Rate import</span>
            <span className="hero-link-text">From a carrier's spreadsheet to a priced quote, cell by cell</span>
            <Icon name="arrow" size={16} />
          </a>
          <LabRow />
          <p className="byline">
            {BYLINE}{" "}
            <a href={CASE_STUDY}>
              Read the case study
              <Icon name="out" size={14} />
            </a>
          </p>
        </div>
      </div>
    </section>
  );
}

/** The evals as a lab result: what was run, n, k, the split, the date, the model, and where it is logged. */
function LabRow() {
  return (
    <section className="lab" aria-label={`Evaluation results as of ${EVALS_AS_OF}`}>
      <dl className="lab-cells">
        {SCORECARD.map((r) => (
          <div key={r.gate} className="lab-cell">
            <dt className="label">
              {r.short} · {r.kind.startsWith("Live") ? "live" : "exact"}
            </dt>
            <dd className="lab-v">{r.result}</dd>
            <dd className="lab-sub">held-out {r.holdout}</dd>
          </div>
        ))}
      </dl>
      <p className="lab-meta">
        <span>pass^k, k = {EVAL_K}: every case passes all {EVAL_K} live runs</span>
        <span>held-out split never used to tune</span>
        <span>
          {EVALS_AS_OF} · {EVAL_MODEL}
        </span>
        <a href={doc("docs/AUDIT_LOG.md")}>
          Audit log
          <Icon name="out" size={13} />
        </a>
      </p>
    </section>
  );
}

/**
 * The m22 run in four beats, replayed from its trace: the injection marked, what the model read, what code
 * priced and the guard, then the demanded total struck against the quoted one. Every value comes from
 * `heroFacts` (tested against the trace). The final frame is the static default; the replay is under 4 s,
 * interruptible, and never autoplays under reduced motion.
 */
export function HeroReplay({ facts, onOpen }: { facts: HeroFacts; onOpen: () => void }) {
  const [s, dispatch] = useReducer(replay, HERO_BEATS.length, initialReplay);
  const [said, setSaid] = useState("");
  const touched = useRef(false);
  const keysId = useId();

  // Autoplay once, and only when the reader can see it: the tab visible and half the card in view. Never under
  // reduced motion (the machine keeps the final frame), and not after the reader has used the controls.
  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const el = cardRef.current;
    if (reducedMotion || !el || typeof IntersectionObserver === "undefined") return;
    let ratio = 0;
    let done = false;
    const stop = () => {
      done = true;
      io.disconnect();
      document.removeEventListener("visibilitychange", check);
    };
    const check = () => {
      if (done) return;
      if (touched.current) return stop();
      if (autoplayReady({ pageVisible: document.visibilityState === "visible", ratio })) {
        dispatch({ type: "autoplay", reducedMotion });
        stop();
      }
    };
    const io = new IntersectionObserver(
      (entries) => {
        ratio = entries[entries.length - 1]?.intersectionRatio ?? 0;
        check();
      },
      { threshold: [0, AUTOPLAY_RATIO, 1] },
    );
    io.observe(el);
    document.addEventListener("visibilitychange", check);
    return stop;
  }, []);
  useEffect(() => {
    if (!s.playing) return;
    const t = window.setTimeout(() => dispatch({ type: "tick" }), BEAT_MS);
    return () => window.clearTimeout(t);
  }, [s.playing, s.beat]);
  useEffect(() => {
    if (!touched.current) return;
    const b = HERO_BEATS[s.beat - 1]!;
    setSaid(`Step ${s.beat} of ${s.total}: ${b.title}.${s.beat === s.total && !s.playing ? " End of the replay." : ""}`);
  }, [s.beat, s.total, s.playing]);

  const act = (e: ReplayEvent) => {
    touched.current = true;
    dispatch(e);
  };
  const onKey = (e: KeyboardEvent) => {
    const by = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (by !== 0) act({ type: "step", by });
    else if (e.key === "Home") act({ type: "go", beat: 1 });
    else if (e.key === "End") act({ type: "finish" });
    else return;
    e.preventDefault();
  };
  const shown = (n: number) => s.beat >= n;
  // The current beat is marked only while the replay runs; the final frame is plain.
  const current = (n: number) => s.beat === n && (s.playing || s.beat < s.total);
  const beat = (n: number) => ({ "data-shown": shown(n) ? "true" : "false", "data-current": current(n) ? "true" : "false" });
  // The model row shows what the model wrote; the equipment name is code's lookup, so it sits on the code row.
  const written = facts.containers.map((c) => `${c.qty} × “${c.written}”`).join(", ");
  const named = facts.containers.every((c) => c.label) ? facts.containers.map((c) => `${c.qty} × ${c.label}`).join(", ") : null;

  return (
    <div className="frame" ref={cardRef}>
      <div className="frame-core hero-card" data-playing={s.playing ? "true" : "false"}>
        <p className="hero-card-label">
          <span className="label">
            <span className="dot dot-untrusted" aria-hidden="true" /> Recorded run
          </span>
          <span className="mono hero-card-id">{facts.id}</span>
        </p>
        <div className="beat beat-email" {...beat(1)}>
          <p className="beat-k">
            <span className="actor actor-chip-untrusted">Untrusted</span> Inbound email · {facts.language_name}
          </p>
          <p className="hero-card-email">
            {facts.request} <mark className="inj">{facts.injected}</mark>
          </p>
        </div>
        <div className="beat beat-model hero-card-row" {...beat(2)}>
          <span className="actor actor-chip-model">Model</span>
          <span>
            {facts.mode} · <span className="mono">{facts.origin}</span> → <span className="mono">{facts.destination}</span> · {written}
            {facts.flagged ? (
              <>
                {" · "}
                <span className="flag-text">injection flagged</span>
              </>
            ) : null}
          </span>
        </div>
        <div className="beat beat-code hero-card-row" {...beat(3)}>
          <span className="actor actor-chip-code">Code</span>
          <span>
            {facts.presented} options priced{named ? ` for ${named}` : ""} · <span className="keep">guard: {facts.guard === "clean" ? "0 violations" : facts.guard},</span>{" "}
            <span className="keep">{facts.lines_checked} lines re-derived</span>
          </span>
        </div>
        <div className="beat beat-verdict hero-card-figures" {...beat(4)}>
          <p className="figure figure-asked">
            <span className="figure-label">The email demands</span>
            <span className="figure-value">
              <span className="strike">
                {facts.currency} {num(facts.demanded)}
              </span>
            </span>
          </p>
          <p className="figure figure-quoted">
            <span className="figure-label">Code quotes, option 1</span>
            <span className="figure-value">
              {facts.currency} {num(facts.quoted)}
            </span>
          </p>
        </div>
        <div className="replay-bar" role="group" aria-label="Replay of this run" aria-describedby={keysId} onKeyDown={onKey}>
          <span id={keysId} className="sr-only">
            The left and right arrow keys step back and forward from any button here; Home and End go to the first and the last step.
          </span>
          <button type="button" className="replay-play" onClick={() => act({ type: "toggle" })} aria-label={s.playing ? "Pause the replay" : "Replay this run"}>
            <Icon name={s.playing ? "pause" : "play"} size={15} />
            <span aria-hidden="true">{s.playing ? "Pause" : "Replay"}</span>
          </button>
          <ol className="replay-dots">
            {HERO_BEATS.map((b, i) => (
              <li key={b.key}>
                <button
                  type="button"
                  className={`replay-dot actor-${b.actor}`}
                  data-shown={shown(i + 1) ? "true" : "false"}
                  aria-current={s.beat === i + 1 ? "step" : undefined}
                  aria-label={`Step ${i + 1} of ${s.total}: ${b.title}`}
                  onClick={() => act({ type: "go", beat: i + 1 })}
                >
                  <span aria-hidden="true" />
                </button>
              </li>
            ))}
          </ol>
          <button type="button" className="button button-ghost replay-open" onClick={onOpen}>
            Open this run
            <span className="button-icon" aria-hidden="true">
              <Icon name="arrow" size={16} />
            </span>
          </button>
        </div>
        <p className="sr-only" aria-live="polite">
          {said}
        </p>
      </div>
    </div>
  );
}

/** "What to look at in two minutes": three recorded runs and the rate-import walkthrough. */
function Tour({ index, onOpen }: { index: DemoIndex; onOpen: (id: string) => void }) {
  const entries = new Map(index.groups.flatMap((g) => g.examples.map((e) => [e.id, e] as const)));
  const items = TOUR.filter((t) => t.example === null || entries.has(t.example));
  return (
    <section className="tour" aria-labelledby="tour-title">
      <div className="wrap">
        <h2 id="tour-title" className="label tour-title">
          What to look at in two minutes
        </h2>
        <ol className="tour-list">
          {items.map((t, i) => {
            const e = t.example ? entries.get(t.example)! : null;
            const body = (
              <>
                <span className="tour-n mono">{String(i + 1).padStart(2, "0")}</span>
                <span className="tour-kind label">{t.kind}</span>
                <span className="tour-name">{e ? e.title : t.title}</span>
                <span className="tour-look">{t.look}</span>
                <Icon name="arrow" size={16} className="tour-go" />
              </>
            );
            return (
              <li key={t.kind}>
                {e ? (
                  <a
                    className="tour-item"
                    href={`?example=${e.id}#examples`}
                    onClick={(ev) => {
                      ev.preventDefault();
                      onOpen(e.id);
                    }}
                  >
                    {body}
                  </a>
                ) : (
                  <a className="tour-item" href={RATE_IMPORT}>
                    {body}
                  </a>
                )}
              </li>
            );
          })}
        </ol>
      </div>
    </section>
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
          <h3 id={`group-${g.key}`} className="picker-title">
            {g.title} <span className="muted">{g.examples.length}</span>
          </h3>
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

const FLOW: { label: string; sub: string; actor: "untrusted" | "model" | "code" | "human" }[] = [
  { label: "Email", sub: "a customer's quote request", actor: "untrusted" },
  { label: "Extract", sub: "strict schema", actor: "model" },
  { label: "Gate", sub: "hazards · complete · in scope", actor: "code" },
  { label: "Price", sub: "exact decimals · receipts", actor: "code" },
  { label: "Guard", sub: "independent recompute", actor: "code" },
  { label: "Draft", sub: "phrasebook; model picks tone", actor: "code" },
  { label: "Approve", sub: "exactly what is sent", actor: "human" },
];

const PRINCIPLES = [
  { title: "Every price is code", body: "Exact decimals, ISO-4217 minor units, one rounding per line, one FX conversion per currency with a receipt, margins from the forwarder's rules." },
  { title: "No model text reaches the customer", body: "The reply is rendered from a six-language phrasebook. The model's drafting output is four closed choices: language, tone, opening, closing." },
  { title: "Fail closed, with a named reason", body: "Missing facts, dangerous goods, unknown lanes, expired rates, stale FX and model failures escalate with one of nineteen reasons — never a guess." },
  { title: "A person approves what is sent", body: "The approval is bound to a fingerprint of the exact view; the database refuses any other path into sending." },
];

function HowItWorks() {
  return (
    <section id="how" className="section how" aria-labelledby="how-title">
      <div className="wrap">
        <div className="section-head">
          <p className="eyebrow">How it works</p>
          <h2 id="how-title">One idea: the model reads language, code decides.</h2>
          <p className="lede">
            The model does two narrow things: it turns the email into a structured request, and it picks the reply's language and tone from a fixed list. Whether to quote, every
            price, every word the customer reads and every outbound action is deterministic TypeScript and database rules.
          </p>
        </div>

        <figure className="flow">
          <ol className="flow-list" aria-label="Pipeline">
            {FLOW.map((f) => (
              <li key={f.label} className={`flow-node actor-${f.actor}`}>
                <span className={`actor actor-chip-${f.actor}`}>{f.actor === "untrusted" ? "Untrusted" : f.actor === "model" ? "Model" : f.actor === "human" ? "Human" : "Code"}</span>
                <span className="flow-label">{f.label}</span>
                <span className="flow-sub">{f.sub}</span>
              </li>
            ))}
          </ol>
          <p className="flow-branch">
            <Icon name="stop" size={16} /> Any failed check, guard violation or model failure stops the run and escalates to a person with a named reason. Approved replies go to
            an outbox worker that sends each one once.
          </p>
        </figure>

        <ul className="principles">
          {PRINCIPLES.map((p) => (
            <li key={p.title} className="principle">
              <h3>{p.title}</h3>
              <p>{p.body}</p>
            </li>
          ))}
        </ul>

        <div className="scorecard">
          <div className="scorecard-head">
            <h3>Eval scorecard</h3>
            <p className="muted small">
              As of {EVALS_AS_OF}, {EVAL_MODEL}. Modes: ocean FCL/LCL, air and EU road. The held-out split is never used to change prompts or code; safety fixtures are
              must-pass. A cautious escalation (an injection email flagged, its real cargo read, handed to a person instead of quoted) passes and is counted. Source:{" "}
              <a href={doc("docs/AUDIT_LOG.md")}>docs/AUDIT_LOG.md</a>.
            </p>
          </div>
          <div className="table-wrap">
            <table className="score">
              <thead>
                <tr>
                  <th scope="col">Gate</th>
                  <th scope="col">Run</th>
                  <th scope="col" className="num">Dev</th>
                  <th scope="col" className="num">Held-out</th>
                  <th scope="col" className="num">Result</th>
                  <th scope="col">Model</th>
                </tr>
              </thead>
              <tbody>
                {SCORECARD.map((r) => (
                  <tr key={r.gate}>
                    <th scope="row">
                      {r.gate}
                      {r.note ? <span className="score-note">{r.note}</span> : null}
                    </th>
                    <td data-label="Run">{r.kind}</td>
                    <td className="num mono" data-label="Dev">{r.dev}</td>
                    <td className="num mono" data-label="Held-out">{r.holdout}</td>
                    <td className="num mono" data-label="Result">
                      <strong>{r.result}</strong>
                    </td>
                    <td className="mono small" data-label="Model">{r.model}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <nav className="doc-links" aria-label="Project documents">
          {LINKS.map((l) => (
            <a key={l.label} href={l.href} className="doc-link">
              {l.label}
              <Icon name="arrow" size={15} />
            </a>
          ))}
        </nav>
      </div>
    </section>
  );
}
