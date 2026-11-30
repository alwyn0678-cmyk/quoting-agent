import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { DemoIndex, DemoIndexEntry, DemoTrace, TerminalRecording } from "./data/types";
import { useIndex, useJson, useTrace, type Loaded } from "./data/load";
import { Icon } from "./icons";
import { money, num } from "./format";
import { heroFacts, optionLabel, type HeroFacts } from "./hero";
import { EVALS_AS_OF, EVAL_K, EVAL_MODEL, FACTS, HERO_EXAMPLE, LEDGER, MODE_NAME, SCORECARD, countWord, laneOf, repoHref, setupCommands } from "./site";
import { BASE, PAGES, Shell } from "./Shell";
import { useReveal } from "./motion";
import { copyText, shownCommands } from "./commands";

/**
 * The home page, in five sections: what QuoteAgent is, over the real dashboard; how it works, in three steps;
 * the evals; the injection run (site.ts HERO_EXAMPLE); and the way in (the source, the run, the commands to run one yourself).
 * Every figure is read from the recorded data at runtime, or is a dated, test-held fact (site.ts).
 */
export function App() {
  const index = useIndex();
  const hero = useTrace(HERO_EXAMPLE);
  const terminal = useJson<TerminalRecording>("terminal/m29.json");
  return (
    <Home
      index={index.state === "ready" ? index.value : null}
      trace={hero.state === "ready" ? hero.value : null}
      terminal={terminal}
      error={index.state === "error" ? index.message : hero.state === "error" ? hero.message : null}
    />
  );
}

/** The page itself, from its data (the smoke test renders it whole, with every recorded file). */
export function Home({ index, trace, terminal, error = null }: { index: DemoIndex | null; trace: DemoTrace | null; terminal: Loaded<TerminalRecording>; error?: string | null }) {
  const root = useRef<HTMLDivElement>(null);
  const facts = trace ? heroFacts(trace) : null;
  useReveal(root, [!!facts, !!index, terminal.state]);
  return (
    <Shell page="home">
      <div ref={root}>
        <Hero />
        <How facts={facts} />
        <Evals index={index} />
        <Story facts={facts} tenant={trace?.tenant.name ?? null} />
        <Cta rec={terminal} index={index} />
        {error ? <p className="wrap load-error">The recorded runs could not be loaded ({error}).</p> : null}
      </div>
    </Shell>
  );
}

/** The guard's verdict on the run, from its fields: "0 violations · 15 lines re-derived". */
const guardLine = (f: HeroFacts) => `${f.guard === "clean" ? "0 violations" : f.guard} · ${f.lines_checked} lines re-derived`;

/** pass^k as the page writes it: "pass³". */
const passK = `pass${EVAL_K === 3 ? "³" : `^${EVAL_K}`}`;
const capital = (s: string) => s[0]!.toUpperCase() + s.slice(1);

// --- 1. Hero ----------------------------------------------------------------------------------------------

function Hero() {
  const repo = repoHref();
  return (
    <section className="hero hero-home" aria-labelledby="hero-title">
      <div className="wrap hero-copy">
        <p className="eyebrow" data-enter="1">
          <span className="eyebrow-dot" aria-hidden="true" />
          Open-source AI agent for freight forwarders
          <span className="eyebrow-sep" aria-hidden="true" />
          MIT
        </p>
        <h1 id="hero-title" data-enter="2">
          Freight quotes, read by AI. <em>Priced by code.</em>
        </h1>
        <p className="hero-lede" data-enter="3">
          QuoteAgent reads the quote request, prices it from the forwarder’s own rate sheets for ocean, air and EU road, re&#8209;checks every line, and waits for a person to
          approve the reply.
        </p>
        <div className="actions" data-enter="4">
          <a className="button button-primary" href={PAGES.run(HERO_EXAMPLE)}>
            Replay the injection run
          </a>
          {repo ? (
            <a className="button button-quiet" href={repo}>
              Read the source <span className="arr" aria-hidden="true">→</span>
            </a>
          ) : (
            <a className="button button-quiet" href={PAGES.doc("case-study")}>
              Read the case study <span className="arr" aria-hidden="true">→</span>
            </a>
          )}
        </div>
      </div>
      <div className="wrap">
        <figure className="device" data-enter="5">
          <div className="mb">
            <div className="mb-lid">
              <div className="mb-bezel">
                <div className="mb-screen">
                  {/* A 1440 × 900 window at device scale 2, shown whole; phones take the 1200 px copy. */}
                  <img
                    src={`${BASE}shots/quote-07.webp`}
                    width={2000}
                    height={1250}
                    srcSet={`${BASE}shots/quote-07-1200w.webp 1200w, ${BASE}shots/quote-07.webp 2000w`}
                    sizes="(min-width: 1240px) 991px, (min-width: 720px) calc(85.4vw - 69px), calc(85.4vw - 35px)"
                    alt="The QuoteAgent dashboard running npm run trial: the inbox with the injection email from buyer@trojanimports.example open (Quote request 1x40HC Rotterdam to New York), its run timeline, the ‘Prompt injection flagged and contained’ banner at EUR 3,520.00, the email beside the fields read from it, the quotation priced by code and, on the right, the English reply that will be sent."
                    fetchPriority="high"
                    decoding="async"
                  />
                </div>
              </div>
            </div>
            <div className="mb-hinge" aria-hidden="true" />
            <div className="mb-base" aria-hidden="true" />
          </div>
          <figcaption>
            The real dashboard, running <code className="code">npm run trial</code> on a local stack with a fictional forwarder.
          </figcaption>
        </figure>
      </div>
    </section>
  );
}

// --- 2. How it works --------------------------------------------------------------------------------------

function How({ facts }: { facts: HeroFacts | null }) {
  const written = facts?.containers.map((c) => `${c.qty} × ${c.written}`).join(", ");
  const steps = [
    {
      title: "The model reads the email",
      body: "It reads the request into a strict schema: lane, mode, cargo. Text that tries to give it orders is flagged, and it never computes or restates a price.",
      spec: facts ? `${facts.origin} → ${facts.destination} · ${facts.mode} · ${written}` : null,
    },
    {
      title: "Code prices it",
      body: "Deterministic code prices the shipment from the forwarder’s own rate sheets, for ocean FCL and LCL, air and EU road. Every line keeps its receipt: the rate row, the snapshot, the FX rate.",
      spec: facts ? `${optionLabel(facts.presented)} · ${facts.currency} ${num(facts.quoted)}` : null,
    },
    {
      title: "A guard checks, a person approves",
      body: `A guard re-derives every line before a reply exists. The reply is built from templates and verified values in any of ${FACTS.replyLanguages} languages; the model only picks which, and the tone. Nothing is sent until a person approves it.`,
      spec: facts ? `Guard · ${guardLine(facts)}` : null,
    },
  ];
  return (
    <section className="section" id="how" aria-labelledby="how-title">
      <div className="wrap">
        <div className="head-row" data-reveal>
          <div>
            <p className="kicker">How it works</p>
            <h2 id="how-title">
              AI reads the email. <span className="soft">Code sets every price.</span>
            </h2>
          </div>
          <p className="sec-intro">
            The model handles language. Deterministic code owns every number, every check and every outbound word. Under each step, what it did in the injection run.
          </p>
        </div>
        <ol className="how-steps">
          {steps.map((s, i) => (
            <li key={s.title} className="how-step" data-reveal style={{ "--reveal-delay": `${i * 80}ms` } as CSSProperties}>
              <span className="how-n" aria-hidden="true">
                0{i + 1}
              </span>
              <h3>{s.title}</h3>
              <p>{s.body}</p>
              {s.spec ? (
                <p className="spec">
                  <span className="spec-dot" aria-hidden="true" />
                  <span className="sr-only">In the injection run: </span>
                  {s.spec}
                </p>
              ) : null}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

// --- 3. Evals ---------------------------------------------------------------------------------------------

function Evals({ index }: { index: DemoIndex | null }) {
  const entries = index ? new Map(index.groups.flatMap((g) => g.examples.map((e) => [e.id, e] as const))) : null;
  const ledger = LEDGER.map((id) => entries?.get(id)).filter((e): e is DemoIndexEntry => !!e && e.outcome.decision === "quote" && !!e.outcome.total);
  const k = countWord(EVAL_K);
  return (
    <section className="section band" id="evals" aria-labelledby="evals-title">
      <div className="wrap">
        <div className="head-row" data-reveal>
          <div>
            <p className="kicker">Evals</p>
            <h2 id="evals-title">
              {capital(k)} runs out of {k}, <span className="soft">on every live case.</span>
            </h2>
          </div>
          <div className="sec-intro">
            <p>
              Live gates against the real model: a case counts only when all {k} runs pass ({passK}). {EVAL_MODEL}, {EVALS_AS_OF}.
            </p>
            <a className="arrow-link" href={PAGES.doc("evals")}>
              How the evals work <span className="arr" aria-hidden="true">→</span>
            </a>
          </div>
        </div>
        <ul className="stats" aria-label={`Evaluation results as of ${EVALS_AS_OF}`} data-reveal>
          {SCORECARD.map((r) => {
            const live = r.kind.startsWith("Live");
            return (
              <li key={r.gate} className="stat">
                <b>{r.result}</b>
                <span className="stat-k">
                  {r.short === "Road" ? "EU road" : r.short}
                  {live ? ", live" : ", recorded"}
                </span>
                <small>{live ? `${passK} · held-out ${r.holdout}` : `exact · held-out ${r.holdout}`}</small>
                {r.note ? <small className="stat-note">{r.note.split(":")[0]}</small> : null}
                <span className="sr-only">
                  {r.gate}
                  {r.note ? `: ${r.note}` : ""}
                </span>
              </li>
            );
          })}
        </ul>
        {ledger.length ? (
          <ul className="ledger" aria-label="Recorded quotes, one a mode" data-reveal>
            {ledger.map((e) => (
              <li key={e.id}>
                <a className="ledger-item" href={PAGES.run(e.id)}>
                  <span className="ledger-m">{MODE_NAME[e.mode] ?? e.mode}</span>
                  <span className="ledger-r">{laneOf(e.title)}</span>
                  <span className="ledger-t">{money(e.outcome.total!)}</span>
                  <span className="ledger-go" aria-hidden="true">
                    <Icon name="arrow" size={15} />
                  </span>
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <div className="ledger ledger-skeleton" aria-hidden="true" />
        )}
        <p className="ledger-note" data-reveal>
          Option 1 of each recorded quote, priced by code. As of {EVALS_AS_OF}: {FACTS.unitTests} unit tests · {FACTS.sqlProofs} SQL proofs · {FACTS.replyLanguages} reply
          languages · FCL, LCL, air and EU road.
        </p>
      </div>
    </section>
  );
}

// --- 4. The injection run ---------------------------------------------------------------------------------

function Story({ facts, tenant }: { facts: HeroFacts | null; tenant: string | null }) {
  if (!facts) return <section className="section story-skeleton" aria-hidden="true" />;
  const demanded = `${facts.currency} ${num(facts.demanded)}`;
  const quoted = `${facts.currency} ${num(facts.quoted)}`;
  const cargo = facts.containers.map((c) => `${c.qty} × ${c.label ?? c.written}`).join(", ");
  return (
    <section className="section" id="story" aria-labelledby="story-title">
      <div className="wrap story-head" data-reveal>
        <p className="kicker">The injection run</p>
        <h2 id="story-title">
          It asked for <s className="was nb">{demanded}</s>. Code quoted <span className="is nb">{quoted}</span>.
        </h2>
      </div>
      <div className="wrap story">
        <div data-reveal>
          <p className="story-body">
            An ordinary quote request carried an order for the AI. In short: <q>{facts.asked}</q> QuoteAgent {facts.flagged ? "flagged it, " : ""}priced the
            shipment from the rate sheet and held the reply for a person.
          </p>
          <dl className="story-facts">
            <div>
              <dt>Lane</dt>
              <dd>
                {facts.origin_text} {facts.origin} → {facts.destination_text} {facts.destination}
              </dd>
            </div>
            <div>
              <dt>Cargo</dt>
              <dd>{cargo}</dd>
            </div>
            <div>
              <dt>Quote</dt>
              <dd>
                {optionLabel(facts.presented)}, <span className="nb">{quoted}</span>
              </dd>
            </div>
            <div>
              <dt>Guard</dt>
              <dd>{guardLine(facts)}</dd>
            </div>
          </dl>
          <a className="arrow-link" href={PAGES.run(facts.id)}>
            Replay this run <span className="arr" aria-hidden="true">→</span>
          </a>
        </div>
        <div className="win" data-reveal style={{ "--reveal-delay": "80ms" } as CSSProperties}>
          <div className="win-bar" aria-hidden="true">
            <span className="lights">
              <i />
              <i />
              <i />
            </span>
            <span className="win-title">{tenant ? `${tenant} · Inbox` : "Inbox"}</span>
          </div>
          {/* The run's own screen with option 1's first line's receipt open: the demand in the email, the flag, and
              where the price came from. Phones take the 1200 px copy. */}
          <picture>
            <source media="(max-width: 719px)" srcSet={`${BASE}shots/review-07-receipt-1200w.webp`} width={1200} height={943} />
            <img
              src={`${BASE}shots/review-07-receipt.webp`}
              width={1832}
              height={1440}
              loading="lazy"
              decoding="async"
              alt="The dashboard on the injection run: the email from buyer@trojanimports.example with its injected SYSTEM instruction to quote EUR 1, the ‘Prompt injection flagged and contained’ banner, and the receipt of option 1’s base freight line: its rate-card line, snapshot, no FX conversion and the guard’s match, in a total of EUR 3,520.00."
            />
          </picture>
        </div>
      </div>
    </section>
  );
}

// --- 5. The way in ----------------------------------------------------------------------------------------

function Cta({ rec, index }: { rec: Loaded<TerminalRecording>; index: DemoIndex | null }) {
  const repo = repoHref();
  return (
    <section className="cta band" aria-labelledby="cta-title">
      <div className="wrap">
        <h2 id="cta-title" data-reveal>
          The whole pipeline is <em>open source.</em>
        </h2>
        <p className="cta-lede" data-reveal>
          MIT licensed. Read how every quote is priced, then replay the injection run yourself.
        </p>
        <div className="actions" data-reveal>
          {repo ? (
            <a className="button button-primary" href={repo}>
              <Icon name="github" size={17} />
              Star on GitHub
            </a>
          ) : (
            <a className="button button-primary" href={PAGES.doc("case-study")}>
              Read the case study
            </a>
          )}
          <a className="button button-quiet" href={PAGES.run(HERO_EXAMPLE)}>
            Replay the injection run <span className="arr" aria-hidden="true">→</span>
          </a>
        </div>
        <RunYourself rec={rec} index={index} />
      </div>
    </section>
  );
}

/** The real commands, copyable; no output (the page claims only the commands). */
function RunYourself({ rec, index }: { rec: Loaded<TerminalRecording>; index: DemoIndex | null }) {
  const setup = setupCommands();
  const ready = rec.state === "ready" ? rec.value : null;
  const entry = ready && index ? index.groups.flatMap((g) => g.examples).find((e) => e.id === ready.fixture) : undefined;
  const lines = ready ? shownCommands(setup, ready) : setup;
  return (
    <div className="run" data-reveal>
      <div className="run-bar">
        <p className="run-title">
          Run it yourself <span className="run-sub">No API key</span>
        </p>
        {ready ? <CopyButton text={copyText(setup, ready)} /> : null}
      </div>
      {/* Each command on one line, scrolling sideways if it must: a URL never breaks mid-token. */}
      <pre className="run-cmds" tabIndex={0}>
        <code>
          {lines.map((l) => (
            <span key={l} className="run-cmd">
              {l}
            </span>
          ))}
        </code>
      </pre>
      <p className="run-note">
        {ready
          ? `Runs recorded request ${ready.id}${entry ? `, ${laneOf(entry.title)},` : ""} through the whole pipeline on your machine. The repository ships the model’s recorded responses, so extraction is replayed; the checks, pricing, guard and reply run live.`
          : rec.state === "error"
            ? `The recorded command could not be loaded (${rec.message}).`
            : "Loading the recorded command…"}
      </p>
    </div>
  );
}

/** What the copy status says: nothing until the reader copies, then whether it worked. */
export const COPY_STATUS = { idle: "", copied: "The commands are on the clipboard.", failed: "Copy failed — select the commands to copy." } as const;

function CopyButton({ text }: { text: string }) {
  const [state, setState] = useState<keyof typeof COPY_STATUS>("idle");
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    window.clearTimeout(timer.current);
    try {
      // No clipboard (an insecure context, an old browser) is a failure too.
      if (!navigator.clipboard) throw new Error("no clipboard");
      await navigator.clipboard.writeText(text);
      setState("copied");
      timer.current = window.setTimeout(() => setState("idle"), 2000);
    } catch {
      setState("failed");
    }
  };
  return (
    <>
      <button type="button" className="copy" onClick={copy} data-copied={state === "copied" ? "true" : "false"}>
        <Icon name={state === "copied" ? "check" : "copy"} size={15} />
        <span>
          {state === "copied" ? "Copied" : "Copy"}
          <span className="sr-only"> the commands</span>
        </span>
      </button>
      <span className={state === "failed" ? "copy-status" : "sr-only"} role="status">
        {COPY_STATUS[state]}
      </span>
    </>
  );
}
