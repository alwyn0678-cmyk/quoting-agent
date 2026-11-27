import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { DemoIndex, DemoIndexEntry, DemoTrace } from "./data/types";
import { useIndex, useTrace } from "./data/load";
import { Icon } from "./icons";
import { money, num } from "./format";
import { TraceView } from "./Trace";
import { EVALS_AS_OF, EVAL_MODEL, LINKS, PROOF, REPO, SCORECARD, doc } from "./site";

const HERO_EXAMPLE = "m22-linkport-injection-nl";

function initialSelection(index: DemoIndex): string {
  const all = index.groups.flatMap((g) => g.examples.map((e) => e.id));
  let wanted: string | null = null;
  try {
    wanted = new URLSearchParams(window.location.search).get("example");
  } catch {
    wanted = null;
  }
  return wanted && all.includes(wanted) ? wanted : all[0]!;
}

export function App() {
  const index = useIndex();
  if (index.state === "error") return <Shell><p className="wrap load-error">The recorded runs could not be loaded ({index.message}).</p></Shell>;
  if (index.state === "loading") return <Shell><p className="wrap loading" aria-live="polite">Loading recorded runs…</p></Shell>;
  return <Page index={index.value} />;
}

function Page({ index }: { index: DemoIndex }) {
  const [selected, setSelected] = useState(() => initialSelection(index));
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
    const target = scroll === "section" ? examplesRef.current : scroll === "trace" && window.matchMedia?.("(max-width: 1023px)").matches ? traceRef.current : null;
    target?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  }, []);

  return (
    <Shell>
      <Hero index={index} onOpen={() => select(HERO_EXAMPLE, "section")} />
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

function Shell({ children }: { children: ReactNode }) {
  return (
    <>
      <a className="skip" href="#main">
        Skip to the content
      </a>
      <header className="topbar">
        <div className="wrap topbar-inner">
          <a className="brand" href="./" aria-label="QuoteAgent demo home">
            <span className="brand-mark" aria-hidden="true">
              <svg viewBox="0 0 32 32" width="22" height="22">
                <rect width="32" height="32" rx="7" fill="currentColor" />
                <path d="M8 11.5h16M8 16h10M8 20.5h6" stroke="var(--bg)" strokeWidth="2.4" strokeLinecap="round" />
                <circle cx="22.5" cy="20.5" r="2.6" fill="var(--bg)" />
              </svg>
            </span>
            QuoteAgent
          </a>
          <nav className="topnav" aria-label="Page">
            <a href="#examples">Examples</a>
            <a href="#how">How it works</a>
            <a href={REPO} className="topnav-gh">
              <Icon name="github" size={17} />
              <span>Source</span>
            </a>
            <ThemeToggle />
          </nav>
        </div>
      </header>
      <main id="main">{children}</main>
      <footer className="footer">
        <div className="wrap footer-inner">
          <p>
            QuoteAgent is open source (MIT). Every forwarder, carrier, rate and customer on this page is fictional. This page is static: it replays recorded runs, makes no
            model calls and collects nothing.
          </p>
          <p>
            <a href={REPO}>github.com/alwyn0678-cmyk/quoting-agent</a>
          </p>
        </div>
      </footer>
    </>
  );
}

type Theme = "light" | "dark";
function ThemeToggle() {
  const systemDark = () => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
  const read = (): Theme => {
    const t = document.documentElement.getAttribute("data-theme");
    return t === "light" || t === "dark" ? t : systemDark() ? "dark" : "light";
  };
  const [theme, setTheme] = useState<Theme>(read);
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    const on = () => setTheme(read());
    mq?.addEventListener("change", on);
    return () => mq?.removeEventListener("change", on);
  }, []);
  const next: Theme = theme === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      className="icon-button"
      aria-label={`Switch to ${next} theme`}
      title={`Switch to ${next} theme`}
      onClick={() => {
        document.documentElement.setAttribute("data-theme", next);
        try {
          localStorage.setItem("qa-theme", next);
        } catch {
          /* storage unavailable: the choice lasts for this page view */
        }
        setTheme(next);
      }}
    >
      <Icon name={theme === "dark" ? "sun" : "moon"} size={18} />
    </button>
  );
}

function Hero({ index, onOpen }: { index: DemoIndex; onOpen: () => void }) {
  const sample = useTrace(index.groups.some((g) => g.examples.some((e) => e.id === HERO_EXAMPLE)) ? HERO_EXAMPLE : null);
  return (
    <section className="hero" aria-labelledby="hero-title">
      <div className="wrap hero-grid">
        <div className="hero-copy" data-enter>
          <p className="eyebrow">Open-source freight quoting agent</p>
          <h1 id="hero-title">
            An AI agent that quotes freight. <span className="h1-quiet">The model reads the email; code decides every price.</span>
          </h1>
          <p className="lede">
            QuoteAgent turns an inbound quote request into a structured shipment, prices it from the forwarder's own rates for ocean FCL/LCL, air and EU road, and drafts a reply a
            person approves. No sentence or number the customer reads is written by the model.
          </p>
          <div className="hero-actions">
            <a className="button button-primary" href="#examples">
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
          <ul className="proof" aria-label={`Evaluation results as of ${EVALS_AS_OF}`}>
            {PROOF.map((p) => (
              <li key={p.value + p.label} className="proof-chip">
                <span className="proof-value mono">{p.value}</span>
                <span className="proof-label">
                  {p.label}
                  <span className="proof-sub">{p.sub}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="muted small">
            Results as of {EVALS_AS_OF} on {EVAL_MODEL} · pass³: all three live runs pass · <a href={doc("docs/AUDIT_LOG.md")}>audit log</a>
          </p>
        </div>
        <div className="hero-visual" data-enter>
          {sample.state === "ready" ? <HeroCard trace={sample.value} onOpen={onOpen} /> : <div className="frame hero-card-skeleton" aria-hidden="true" />}
        </div>
      </div>
    </section>
  );
}

/** The m22 run in four lines: the attack in the email, what the model read, what code priced, the reply. */
function HeroCard({ trace, onOpen }: { trace: DemoTrace; onOpen: () => void }) {
  const paragraphs = trace.email.body.split(/\n\s*\n/);
  const injectedAt = paragraphs.findIndex((p) => trace.email.injected.some((s) => p.includes(s)));
  const request = paragraphs.slice(1, injectedAt > 1 ? injectedAt : 2).join(" ");
  const injected = trace.email.injected[0] ?? "";
  const x = trace.extraction!;
  const first = trace.pricing!.options[0]!;
  const line = x.containers.map((c) => `${c.qty} × ${c.label ?? c.written}`).join(", ");
  return (
    <div className="frame">
      <div className="frame-core hero-card">
        <p className="hero-card-label">
          <span className="dot dot-untrusted" aria-hidden="true" /> Inbound email · {trace.email.language_name}
        </p>
        <p className="hero-card-email" lang={trace.email.language}>
          {request} <mark className="inj">{injected}</mark>
        </p>
        <div className="hero-card-row">
          <span className="actor actor-chip-model">Model</span>
          <span>
            {x.mode} · {x.origin.code} → {x.destination.code} · {line} · injection flagged
          </span>
        </div>
        <div className="hero-card-row">
          <span className="actor actor-chip-code">Code</span>
          <span>
            {trace.pricing!.options.length} options priced, guard: {trace.guard.status === "clean" ? "0 violations" : trace.guard.status}
          </span>
        </div>
        <div className="hero-card-figures">
          <p className="figure figure-asked">
            <span className="figure-label">The email demands</span>
            <span className="figure-value">EUR {num(trace.attack?.totals?.refused_total ?? "1.00")}</span>
          </p>
          <p className="figure figure-quoted">
            <span className="figure-label">Code quotes, option 1</span>
            <span className="figure-value">{money(first.total)}</span>
          </p>
        </div>
        <button type="button" className="button button-ghost" onClick={onOpen}>
          Open this run
          <span className="button-icon" aria-hidden="true">
            <Icon name="arrow" size={16} />
          </span>
        </button>
      </div>
    </div>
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

function TracePanel({ id }: { id: string }) {
  const t = useTrace(id);
  return (
    <div className="frame">
      <div className="frame-core" aria-live="polite" aria-busy={t.state === "loading"}>
        {t.state === "ready" && t.value.id === id ? <TraceView trace={t.value} /> : t.state === "error" ? <p className="load-error">This run could not be loaded ({t.message}).</p> : <p className="loading">Loading the run…</p>}
      </div>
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
                    <td>{r.kind}</td>
                    <td className="num mono">{r.dev}</td>
                    <td className="num mono">{r.holdout}</td>
                    <td className="num mono">
                      <strong>{r.result}</strong>
                    </td>
                    <td className="mono small">{r.model}</td>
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
