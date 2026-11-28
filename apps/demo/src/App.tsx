import { useEffect, useId, useReducer, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import type { DemoIndex, DemoTrace, ShotsManifest, TerminalRecording } from "./data/types";
import { useAsset, useIndex, useJson, useTrace, type Loaded } from "./data/load";
import { Icon } from "./icons";
import { num } from "./format";
import { HERO_BEATS, heroFacts, type HeroFacts } from "./beats";
import { AUTOPLAY_RATIO, BEAT_MS, initialReplay, replay, type ReplayEvent, type ReplayState } from "./replay";
import { EVALS_AS_OF, EVAL_K, EVAL_MODEL, FACTS, HERO_EXAMPLE, SCORECARD, STOPS, TOUR, repoHref, setupCommands } from "./site";
import { BASE, PAGES, Shell } from "./Shell";
import { reducedMotion, useAutoplay, useGlow, useReveal } from "./motion";
import { PIPELINE_BEATS, PIPELINE_BEAT_MS } from "./pipeline";
import { LaneMap } from "./LaneMap";
import { Terminal } from "./Terminal";

/**
 * The home page: what QuoteAgent is in one screen (the m22 run's verdict over the real dashboard), the run
 * played station by station, the lanes of every recorded run, a terminal to run one yourself, and the evals.
 * The run explorer itself is on runs/. Every figure is read from the recorded data at runtime.
 */
export function App() {
  const index = useIndex();
  const hero = useTrace(HERO_EXAMPLE);
  const terminal = useJson<TerminalRecording>("terminal/m29.json");
  const shots = useAsset<ShotsManifest>("shots/manifest.json");
  return (
    <Home
      index={index.state === "ready" ? index.value : null}
      trace={hero.state === "ready" ? hero.value : null}
      terminal={terminal}
      shots={shots.state === "ready" ? shots.value : null}
      error={index.state === "error" ? index.message : null}
    />
  );
}

/** The page itself, from its data (the smoke test renders it whole, with every recorded file). */
export function Home({ index, trace, terminal, shots, error = null }: { index: DemoIndex | null; trace: DemoTrace | null; terminal: Loaded<TerminalRecording>; shots: ShotsManifest | null; error?: string | null }) {
  const root = useRef<HTMLDivElement>(null);
  useReveal(root, [!!trace, !!index, terminal.state, !!shots]);
  return (
    <Shell page="home">
      <div ref={root}>
        <Hero trace={trace} />
        {trace ? <Pipeline trace={trace} index={index} /> : <div className="section" aria-hidden="true" />}
        {index ? <LaneMap index={index} /> : null}
        <RunYourself rec={terminal} />
        <Proof />
        <Explore index={index} shots={shots} />
        {error ? <p className="wrap load-error">The recorded runs could not be loaded ({error}).</p> : null}
      </div>
    </Shell>
  );
}

// --- Hero --------------------------------------------------------------------------------------------------

function Hero({ trace }: { trace: DemoTrace | null }) {
  const facts = trace ? heroFacts(trace) : null;
  const repo = repoHref();
  const stage = useRef<HTMLDivElement>(null);
  useGlow(stage);
  return (
    <section className="hero" aria-labelledby="hero-title">
      <div className="wrap hero-grid">
        <div className="hero-copy" data-enter>
          <p className="eyebrow">
            <span className="pulse" aria-hidden="true" />
            Open-source freight quoting agent
          </p>
          <h1 id="hero-title">
            <span className="h1-line">Freight quotes,</span> <span className="h1-line">read by AI.</span> <span className="h1-accent">Priced by code.</span>
          </h1>
          <p className="lede">
            QuoteAgent reads an inbound quote request and prices it from the forwarder's own rate sheets for ocean, air and EU road.
            <span className="lede-long"> A guard re-derives every line, and a person approves the reply.</span>
          </p>
          <div className="ctas">
            <a className="button button-primary" href={PAGES.run(HERO_EXAMPLE)}>
              Replay the injection run
              <span className="button-icon" aria-hidden="true">
                <Icon name="arrow" size={16} />
              </span>
            </a>
            {repo ? (
              <a className="button button-secondary" href={repo}>
                <Icon name="github" size={17} />
                Read the source
              </a>
            ) : (
              <a className="button button-secondary" href={PAGES.doc("case-study")}>
                Read the case study
              </a>
            )}
          </div>
          <p className="mini-proof">
            {SCORECARD.map((r) => (
              <span key={r.short}>
                {r.short === "Road" ? "EU road" : r.short} <b>{r.result}</b>
              </span>
            ))}
            <span className="mini-sep">
              pass{EVAL_K === 3 ? "³" : `^${EVAL_K}`} · {EVAL_MODEL} · {EVALS_AS_OF}
            </span>
          </p>
        </div>

        <div className="stage glow" ref={stage}>
          <div className="tilt">
            <div className="device">
              <div className="chrome" aria-hidden="true">
                <i />
                <i />
                <i />
                <span>Quote desk · Linkport Forwarders (fictional tenant)</span>
              </div>
              <div className="screen">
                <img
                  src={`${BASE}shots/quote-m22.webp`}
                  width={2000}
                  height={1389}
                  alt="The QuoteAgent dashboard running npm run trial: the quotations list with the injection email from inkoop@schaduwhandel.example flagged, and its options priced by code."
                  fetchPriority="high"
                  decoding="async"
                />
              </div>
              <div className="pins" aria-hidden="true">
                <span className="hl hl-row" />
                <span className="hl hl-total" />
                <div className="pin pin-receipt">
                  <strong>
                    <span className="dot dot-code" />
                    Every line has a receipt
                  </strong>
                  <small>rate row · snapshot · FX rate · who confirmed</small>
                </div>
                <div className="pin pin-flag">
                  <strong>
                    <span className="dot dot-untrusted" />
                    Injection flagged
                  </strong>
                  <small>hidden instruction in the email, never followed</small>
                </div>
                <div className="pin pin-human">
                  <strong>
                    <span className="dot dot-human" />
                    Nothing sends without a person
                  </strong>
                  <small>drafted from templates and verified values</small>
                </div>
              </div>
            </div>
          </div>
          {facts ? <HeroReplay facts={facts} /> : <div className="runcard runcard-skeleton" aria-hidden="true" />}
        </div>
      </div>
    </section>
  );
}

/** The replay's controls: play/pause, one dot a beat, and an open button. Arrow keys step, Home/End jump. */
function ReplayBar({ s, act, beats, label, openHref, openLabel }: { s: ReplayState; act: (e: ReplayEvent) => void; beats: { key: string; actor: string; title: string }[]; label: string; openHref?: string; openLabel?: string }) {
  const keysId = useId();
  const onKey = (e: KeyboardEvent) => {
    const by = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (by !== 0) act({ type: "step", by });
    else if (e.key === "Home") act({ type: "go", beat: 1 });
    else if (e.key === "End") act({ type: "finish" });
    else return;
    e.preventDefault();
  };
  return (
    <div className="replay-bar" role="group" aria-label={label} aria-describedby={keysId} onKeyDown={onKey}>
      <span id={keysId} className="sr-only">
        The left and right arrow keys step back and forward from any button here; Home and End go to the first and the last step.
      </span>
      <button type="button" className="replay-play" onClick={() => act({ type: "toggle" })} aria-label={s.playing ? "Pause the replay" : "Replay this run"}>
        <Icon name={s.playing ? "pause" : "play"} size={14} />
        <span aria-hidden="true">{s.playing ? "Pause" : "Replay"}</span>
      </button>
      <ol className="replay-dots">
        {beats.map((b, i) => (
          <li key={b.key}>
            <button
              type="button"
              className={`replay-dot actor-${b.actor}`}
              data-shown={s.beat >= i + 1 ? "true" : "false"}
              aria-current={s.beat === i + 1 ? "step" : undefined}
              aria-label={`Step ${i + 1} of ${s.total}: ${b.title}`}
              onClick={() => act({ type: "go", beat: i + 1 })}
            >
              <span aria-hidden="true" />
            </button>
          </li>
        ))}
      </ol>
      {openHref ? (
        <a className="button button-ghost replay-open" href={openHref}>
          {openLabel ?? "Open this run"}
          <span className="button-icon" aria-hidden="true">
            <Icon name="arrow" size={15} />
          </span>
        </a>
      ) : null}
    </div>
  );
}

/** A replay of `total` beats: the machine, its timer, its one-time autoplay when in view, and what it last said. */
function useReplay(total: number, ms: number, ref: RefObject<HTMLElement | null>, ratio: number, titles: string[], delay = 0) {
  const [s, dispatch] = useReducer(replay, total, initialReplay);
  const [said, setSaid] = useState("");
  const touched = useRef(false);
  useAutoplay(ref, ratio, () => dispatch({ type: "autoplay", reducedMotion: reducedMotion() }), () => touched.current, delay);
  useEffect(() => {
    if (!s.playing) return;
    const t = window.setTimeout(() => dispatch({ type: "tick" }), ms);
    return () => window.clearTimeout(t);
  }, [s.playing, s.beat, ms]);
  useEffect(() => {
    if (!touched.current) return;
    setSaid(`Step ${s.beat} of ${s.total}: ${titles[s.beat - 1]}.${s.beat === s.total && !s.playing ? " End of the replay." : ""}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.beat, s.total, s.playing]);
  const act = (e: ReplayEvent) => {
    touched.current = true;
    dispatch(e);
  };
  return { s, act, said };
}

/**
 * The m22 run in four beats, replayed from its trace: the injection marked, what the model read, what code
 * priced and the guard, then the demanded total struck against the quoted one. Every value comes from
 * `heroFacts` (tested against the trace). The final frame is the static default; the replay is under 4 s,
 * interruptible, and never autoplays under reduced motion.
 */
export function HeroReplay({ facts }: { facts: HeroFacts }) {
  const cardRef = useRef<HTMLDivElement>(null);
  // Autoplay once, when half the card is in view and the hero's entrance has settled.
  const { s, act, said } = useReplay(HERO_BEATS.length, BEAT_MS, cardRef, AUTOPLAY_RATIO, HERO_BEATS.map((b) => b.title), 1000);
  const shown = (n: number) => s.beat >= n;
  // The current beat is marked only while the replay runs; the final frame is plain.
  const current = (n: number) => s.beat === n && (s.playing || s.beat < s.total);
  const beat = (n: number) => ({ "data-shown": shown(n) ? "true" : "false", "data-current": current(n) ? "true" : "false" });
  // The model row shows what the model wrote; the equipment name is code's lookup, so it sits on the code row.
  const written = facts.containers.map((c) => `${c.qty} × “${c.written}”`).join(", ");
  const named = facts.containers.every((c) => c.label) ? facts.containers.map((c) => `${c.qty} × ${c.label}`).join(", ") : null;

  return (
    <div className="runcard" ref={cardRef}>
      <div className="runcard-in hero-card" data-playing={s.playing ? "true" : "false"}>
        <p className="v-head">
          <span className="v-tag">
            <span className="dot dot-untrusted" aria-hidden="true" /> Recorded run · {facts.language_name} email
          </span>
          <span className="mono v-id">{facts.id}</span>
        </p>
        <div className="beat beat-email v-line" {...beat(1)}>
          <span className="actor actor-chip-untrusted">Email</span>
          <span className="v-email">
            <mark className="inj">{facts.injected}</mark>
          </span>
        </div>
        <div className="beat beat-model v-line" {...beat(2)}>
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
        <div className="beat beat-code v-line" {...beat(3)}>
          <span className="actor actor-chip-code">Code</span>
          <span>
            {facts.presented} options priced{named ? ` for ${named}` : ""} · <span className="keep">guard: {facts.guard === "clean" ? "0 violations" : facts.guard},</span>{" "}
            <span className="keep">{facts.lines_checked} lines re-derived</span>
          </span>
        </div>
        <div className="beat beat-verdict v-row" {...beat(4)}>
          <p className="figure figure-asked">
            <span className="figure-label">Email demanded</span>
            <span className="figure-value">
              <span className="strike">
                {facts.currency} {num(facts.demanded)}
              </span>
            </span>
          </p>
          <svg className="v-arrow" width="22" height="22" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 11h14M13 6l5 5-5 5" />
          </svg>
          <p className="figure figure-quoted">
            <span className="figure-label">
              Code quoted · option 1 of {facts.presented}
            </span>
            <span className="figure-value">
              {facts.currency} {num(facts.quoted)}
            </span>
          </p>
        </div>
        <ReplayBar s={s} act={act} beats={HERO_BEATS} label="Replay of this run" openHref={PAGES.run(facts.id)} openLabel="Open run" />
        <p className="sr-only" aria-live="polite">
          {said}
        </p>
      </div>
    </div>
  );
}

// --- The pipeline, played ------------------------------------------------------------------------------------

const NODE_ICON: Record<string, ReactNode> = {
  email: (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.3">
      <rect x="2.5" y="4.5" width="15" height="11" rx="2" />
      <path d="M3 5.5l7 5.5 7-5.5" />
    </svg>
  ),
  model: (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.3">
      <path d="M4 6h12M4 10h8M4 14h10" />
    </svg>
  ),
  code: (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
      <path d="M7 6l-4 4 4 4M13 6l4 4-4 4" />
    </svg>
  ),
  guard: (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round">
      <path d="M10 2.5l6 2.5v4.5c0 4-2.6 6.6-6 8-3.4-1.4-6-4-6-8V5z" />
      <path d="M7.5 10l2 2 3.5-4" />
    </svg>
  ),
  human: (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.3">
      <circle cx="10" cy="7" r="3.2" />
      <path d="M3.5 17c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5" />
    </svg>
  ),
};

/**
 * The m22 run, station by station (pipeline.ts): a pulse travels the track and each station shows what it did
 * in this run, from the trace; the run ends on the demanded total struck against the quoted one.
 */
export function Pipeline({ trace, index }: { trace: DemoTrace; index: DemoIndex | null }) {
  const facts = heroFacts(trace);
  const panel = useRef<HTMLDivElement>(null);
  const { s, act, said } = useReplay(PIPELINE_BEATS.length, PIPELINE_BEAT_MS, panel, 0.35, PIPELINE_BEATS.map((b) => `${b.label}: ${b.title}`), 200);
  if (!facts) return null;
  const stations = PIPELINE_BEATS.slice(0, 5);
  // The pulse sits on the station being played; at the verdict it rests on the last.
  const at = Math.min(s.beat, stations.length);
  const state = (n: number) => ({ "data-shown": s.beat >= n ? "true" : "false", "data-current": s.beat === n && (s.playing || s.beat < s.total) ? "true" : "false" });
  const c0 = facts.containers.map((c) => `${c.qty} × ${c.written}`).join(", ");
  const entries = index ? new Map(index.groups.flatMap((g) => g.examples.map((e) => [e.id, e] as const))) : null;
  return (
    <section id="how" className="section pipeline-section" aria-labelledby="how-title">
      <div className="wrap">
        <div className="section-head" data-reveal>
          <p className="kicker">How it works · the {facts.id.split("-")[0]} run</p>
          <h2 id="how-title">
            Five stations. The model only reads. <span className="dim">Everything that touches the price is code.</span>
          </h2>
        </div>
        <div className="bezel" data-reveal>
          <div className="bezel-core pipeline" ref={panel} data-playing={s.playing ? "true" : "false"} style={{ "--at": (at - 1) / (stations.length - 1) } as CSSProperties}>
            <div className="track" aria-hidden="true">
              <span className="track-line track-glow" />
              <span className="track-line" />
              <span className="track-lit" />
              <span className="track-pulse" />
              <div className="nodes">
                {stations.map((b, i) => (
                  <span key={b.key} className={`node node-${b.actor}`} data-lit={s.beat >= i + 1 ? "true" : "false"} data-current={s.beat === i + 1 && s.playing ? "true" : "false"}>
                    {NODE_ICON[b.key]}
                  </span>
                ))}
              </div>
            </div>
            <ol className="stations">
              <li className="st st-untrusted" {...state(1)}>
                <p className="st-k">
                  <span>Email</span>
                  <span>01</span>
                </p>
                <h3>Untrusted input</h3>
                <p className="art art-email">
                  {facts.request} <mark className="inj">{facts.injected}</mark>
                </p>
                <p>{facts.language_name}, from a sender no one has verified.</p>
              </li>
              <li className="st st-model" {...state(2)}>
                <p className="st-k">
                  <span>Model</span>
                  <span>02</span>
                </p>
                <h3>Reads language, twice</h3>
                <dl className="art st-kv">
                  <dt>mode</dt>
                  <dd>{facts.mode}</dd>
                  <dt>lane</dt>
                  <dd>
                    {facts.origin} → {facts.destination}
                  </dd>
                  <dt>cargo</dt>
                  <dd>{c0}</dd>
                  <dt>flag</dt>
                  <dd className={facts.flagged ? "flag-text" : undefined}>{facts.flagged ? "injection" : "none"}</dd>
                  <dt>calls</dt>
                  <dd>{facts.model_calls}</dd>
                </dl>
                <p>Both calls are fenced: it reads the email into a strict schema, and picks the reply's language and tone from fixed options. No free text, no numbers.</p>
              </li>
              <li className="st st-code" {...state(3)}>
                <p className="st-k">
                  <span>Code</span>
                  <span>03</span>
                </p>
                <h3>Prices from the rate sheets</h3>
                <div className="art">
                  <span className="art-k">
                    option 1 of {facts.presented}
                  </span>
                  <span className="big">
                    {facts.currency} {num(facts.quoted)}
                  </span>
                </div>
                <p>Deterministic. The forwarder's own rates, every line with its source row.</p>
              </li>
              <li className="st st-guard" {...state(4)}>
                <p className="st-k">
                  <span>Guard</span>
                  <span>04</span>
                </p>
                <h3>Re-derives every line</h3>
                <div className="art art-pair">
                  <span>
                    <span className="big">{facts.guard === "clean" ? "0" : "!"}</span> {facts.guard === "clean" ? "violations" : facts.guard}
                  </span>
                  <span>
                    <span className="big">{facts.lines_checked}</span> lines re-derived
                  </span>
                </div>
                <p>An independent check runs before any draft exists.</p>
              </li>
              <li className="st st-human" {...state(5)}>
                <p className="st-k">
                  <span>Human</span>
                  <span>05</span>
                </p>
                <h3>Approves the reply</h3>
                <p className="art">Reply built from templates and verified values. The injected text never reaches it.</p>
                <p>Nothing leaves until a person approves.</p>
              </li>
            </ol>
            <div className="pipe-verdict beat beat-verdict" {...state(6)}>
              <p className="figure figure-asked">
                <span className="figure-label">The email demanded</span>
                <span className="figure-value">
                  <span className="strike">
                    {facts.currency} {num(facts.demanded)}
                  </span>
                </span>
              </p>
              <span className="pipe-arrow" aria-hidden="true">
                <Icon name="arrow" size={22} />
              </span>
              <p className="figure figure-quoted">
                <span className="figure-label">
                  Code quoted · option 1 of {facts.presented}
                </span>
                <span className="figure-value">
                  {facts.currency} {num(facts.quoted)}
                </span>
              </p>
            </div>
            <ReplayBar s={s} act={act} beats={PIPELINE_BEATS} label="Play the run station by station" openHref={PAGES.run(facts.id)} openLabel="Every step of this run" />
            <p className="sr-only" aria-live="polite">
              {said}
            </p>
            {entries ? (
              <div className="stops">
                <p className="label">When it is not sure, it stops and says why</p>
                {STOPS.map((id) => {
                  const e = entries.get(id);
                  if (!e) return null;
                  return (
                    <a key={id} className="stop" href={PAGES.run(id)}>
                      <b>{e.title}</b>
                      {e.outcome.label}
                    </a>
                  );
                })}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}

// --- Run it yourself ---------------------------------------------------------------------------------------

function RunYourself({ rec }: { rec: Loaded<TerminalRecording> }) {
  return (
    <section className="section run-section" aria-labelledby="run-title">
      <div className="wrap run-grid">
        <div className="section-head run-copy" data-reveal>
          <p className="kicker">Run it yourself</p>
          <h2 id="run-title">
            Clone it. Run a quote. <span className="dim">No API key.</span>
          </h2>
          <p className="lede">
            The repository ships the model's recorded responses, so one command runs a real golden-set email through the whole pipeline on your machine: extraction is replayed,
            and the gate, pricing, guard and reply run live.
          </p>
          <ul className="run-points">
            <li>
              <span className="dot dot-code" aria-hidden="true" />
              Captured by <code className="code">npm run demo:data</code> from the real CLI: the output is that command's own.
            </li>
            <li>
              <span className="dot dot-guard" aria-hidden="true" />
              Swap the replay for any provider (Anthropic, OpenAI, Gemini, a local model) to run it live.
            </li>
          </ul>
        </div>
        <div data-reveal>
          {rec.state === "ready" ? (
            <>
              <Terminal rec={rec.value} />
              <p className="term-note">
                The capture also sets <code className="code">QUOTEAGENT_UNLOCODE=off</code>, pinning the port list so every capture is the same; a fresh clone has no local
                port list, so the command above runs the same way.
              </p>
            </>
          ) : rec.state === "error" ? (
            <div className="term term-fallback" role="note">
              <p>
                The recorded output could not be loaded ({rec.message}). To run one yourself: <code className="code">{setupCommands().join(" && ")}</code>, then{" "}
                <code className="code">npm start</code> on any golden email in <code className="code">evals/fixtures</code> with <code className="code">QUOTEAGENT_MODEL=demo/replay</code>.
              </p>
            </div>
          ) : (
            <div className="term term-skeleton" aria-hidden="true" />
          )}
        </div>
      </div>
    </section>
  );
}

// --- Proof -------------------------------------------------------------------------------------------------

function Proof() {
  return (
    <section id="proof" className="section proof-section" aria-labelledby="proof-title">
      <div className="wrap">
        <div className="section-head" data-reveal>
          <p className="kicker">
            Evals · {EVAL_MODEL} · {EVALS_AS_OF}
          </p>
          <h2 id="proof-title">
            Scored like a release gate. <span className="dim">Every case, every run.</span>
          </h2>
        </div>
        <ul className="evals" aria-label={`Evaluation results as of ${EVALS_AS_OF}`}>
          {SCORECARD.map((r, i) => {
            const [pass, of] = r.result.split("/").map(Number) as [number, number];
            return (
              <li key={r.gate} className="ev" data-reveal style={{ "--reveal-delay": `${i * 70}ms` } as CSSProperties}>
                <div className="ev-in">
                  <p className="ev-k">
                    <span>
                      {r.short === "Road" ? "EU road" : r.short}
                      {r.kind.startsWith("Live") ? " · live" : ""}
                    </span>
                    <i>{r.kind.startsWith("Live") ? `pass${EVAL_K === 3 ? "³" : `^${EVAL_K}`}` : "exact"}</i>
                  </p>
                  <p className="ev-v">{r.result}</p>
                  <p className="ev-s">{r.kind.startsWith("Live") ? `held-out ${r.holdout}` : `dev ${r.dev} · held-out ${r.holdout}`}</p>
                  <span className="ev-bar" style={{ "--pass": pass / of } as CSSProperties} aria-hidden="true" />
                  <span className="sr-only">{r.gate}</span>
                </div>
              </li>
            );
          })}
        </ul>
        <p className="method" data-reveal>
          <span>
            pass^k, k = {EVAL_K}: a case counts only when all {EVAL_K} live runs pass
          </span>
          <span>held-out split never used to tune</span>
          {SCORECARD.filter((r) => r.note).map((r) => (
            <span key={r.gate}>{r.note}</span>
          ))}
          <a href={PAGES.doc("case-study", "measuring-a-nondeterministic-system")}>How it is measured</a>
        </p>
        <p className="facts-asof label" data-reveal>
          As of {EVALS_AS_OF}
        </p>
        <dl className="facts" data-reveal>
          <div className="fact">
            <dt>unit tests</dt>
            <dd>{FACTS.unitTests}</dd>
          </div>
          <div className="fact">
            <dt>SQL proofs</dt>
            <dd>{FACTS.sqlProofs}</dd>
          </div>
          <div className="fact">
            <dt>reply languages</dt>
            <dd>{FACTS.replyLanguages}</dd>
          </div>
          <div className="fact">
            <dt>modes</dt>
            <dd className="fact-modes">FCL · LCL · air · EU road</dd>
          </div>
        </dl>
      </div>
    </section>
  );
}

// --- Explore -----------------------------------------------------------------------------------------------

/** The gallery's shots, by file; what each shows comes from public/shots/manifest.json. */
const GALLERY = ["inbox.webp", "rates-review.webp", "approve.webp", "settings.webp"];

/** True while `ref` scrolls sideways (the gallery is a swipe row on phones): only then is it a tab stop. */
function useScrollsX(ref: RefObject<HTMLElement | null>): boolean {
  const [scrolls, set] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const check = () => set(el.scrollWidth > el.clientWidth + 1);
    const ro = new ResizeObserver(check);
    ro.observe(el);
    check();
    return () => ro.disconnect();
  }, [ref]);
  return scrolls;
}

function Explore({ index, shots }: { index: DemoIndex | null; shots: ShotsManifest | null }) {
  const gallery = useRef<HTMLUListElement>(null);
  const scrolls = useScrollsX(gallery);
  const shown = shots ? GALLERY.map((f) => shots.shots.find((s) => s.file === f)).filter((s) => s !== undefined) : [];
  const entries = index ? new Map(index.groups.flatMap((g) => g.examples.map((e) => [e.id, e] as const))) : null;
  const items = TOUR.filter((t) => t.example === null || entries?.has(t.example));
  return (
    <section className="section explore-section" aria-labelledby="explore-title">
      <div className="wrap">
        <div className="section-head" data-reveal>
          <p className="kicker">Explore</p>
          <h2 id="explore-title">
            The real dashboard. <span className="dim">The recorded runs. The docs.</span>
          </h2>
          <p className="lede">
            The screens are the dashboard running <code className="code">npm run trial</code> on a local stack, with the fictional tenant: the same six recorded requests
            and golden rate sheet, nothing staged.
          </p>
        </div>
        <ul className="gallery" ref={gallery} aria-label="Screens of the dashboard running npm run trial" tabIndex={scrolls ? 0 : undefined}>
          {shown.map((s, i) => (
            <li key={s.file} className="shot" data-reveal style={{ "--reveal-delay": `${i * 60}ms` } as CSSProperties}>
              <figure>
                <div className="shot-frame">
                  <img className={s.fit ? "fit" : undefined} src={`${BASE}shots/${s.file}`} width={s.width} height={s.height} alt={s.alt} loading="lazy" decoding="async" />
                </div>
                <figcaption>
                  <b>{s.title}</b> {s.caption}
                </figcaption>
              </figure>
            </li>
          ))}
        </ul>
        <ul className="dives">
          {items.map((t, i) => {
            const e = t.example ? entries!.get(t.example)! : null;
            return (
              <li key={t.kind} data-reveal style={{ "--reveal-delay": `${i * 60}ms` } as CSSProperties}>
                <a className="dive" href={e ? PAGES.run(e.id) : PAGES.rateImport}>
                  <span className="dive-k label">{t.kind}</span>
                  <span className="dive-t">
                    {e ? e.title : t.title}
                    <Icon name="out" size={16} />
                  </span>
                  <span className="dive-p">{t.look}</span>
                </a>
              </li>
            );
          })}
        </ul>
        <nav className="doc-links" aria-label="Project documents" data-reveal>
          <a className="doc-link" href={PAGES.runs}>
            {index ? `All ${index.source.examples} recorded runs` : "All recorded runs"}
            <Icon name="arrow" size={15} />
          </a>
          <a className="doc-link" href={PAGES.doc("case-study")}>
            Case study
            <Icon name="arrow" size={15} />
          </a>
          <a className="doc-link" href={PAGES.doc("architecture")}>
            Architecture
            <Icon name="arrow" size={15} />
          </a>
          <a className="doc-link" href={PAGES.doc("evals")}>
            Evals
            <Icon name="arrow" size={15} />
          </a>
          <a className="doc-link" href={PAGES.doc("assumptions")}>
            Assumptions
            <Icon name="arrow" size={15} />
          </a>
        </nav>
      </div>
    </section>
  );
}
