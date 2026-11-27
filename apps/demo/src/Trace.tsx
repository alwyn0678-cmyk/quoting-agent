import { useEffect, useId, useState, type ReactNode } from "react";
import type { DemoTrace, OptionLine, PricedOption, Stage, Working } from "./data/types";
import { Icon, type IconName } from "./icons";
import { date, field, kg, money, num, service, unitPrice, yesNo } from "./format";
import { GUARD_CHECKS } from "./site";

type Actor = "untrusted" | "model" | "code" | "human";
const ACTOR_LABEL: Record<Actor, string> = { untrusted: "Untrusted input", model: "Model", code: "Code", human: "Human" };

const STAGES: Stage[] = ["email", "extraction", "checks", "pricing", "guard", "reply", "approval"];

/** Steps opened by default: where this example's story happens. */
function defaultOpen(t: DemoTrace): Set<Stage> {
  if (t.group === "attack") return new Set<Stage>(["email", t.outcome.stopped_at ?? "pricing", ...(t.reply ? (["reply"] as Stage[]) : [])]);
  if (t.group === "escalation") return new Set<Stage>([t.outcome.stopped_at ?? "checks", "approval"]);
  return new Set<Stage>(["pricing", "reply"]);
}

export function TraceView({ trace }: { trace: DemoTrace }) {
  const [open, setOpen] = useState<Set<Stage>>(() => defaultOpen(trace));
  useEffect(() => setOpen(defaultOpen(trace)), [trace]);
  const toggle = (s: Stage) => setOpen((o) => {
    const n = new Set(o);
    if (n.has(s)) n.delete(s);
    else n.add(s);
    return n;
  });
  const allOpen = STAGES.every((s) => open.has(s));
  const stop = trace.outcome.stopped_at;
  const stopIndex = stop ? STAGES.indexOf(stop) : -1;
  // A step after the one that escalated never ran — except "approval", which is where a person picks it up.
  const state = (s: Stage): "done" | "stopped" | "skipped" => {
    if (stop === null) return "done";
    const i = STAGES.indexOf(s);
    if (i === stopIndex) return "stopped";
    if (s === "approval") return "done";
    return i < stopIndex ? "done" : "skipped";
  };

  return (
    <article className="trace" aria-labelledby="trace-title">
      <header className="trace-head">
        <div className="trace-meta">
          <span className="tag">{trace.tenant.name}</span>
          <span className="tag">{trace.tenant.city}</span>
          <span className="tag mono">{trace.email.language.toUpperCase()}</span>
          <span className="tag mono">{trace.extraction?.mode ?? "—"}</span>
          <span className="tag mono" title="Golden-set fixture">
            {trace.fixture.id}
            {trace.fixture.split === "holdout" ? " · held-out" : ""}
            {trace.fixture.must_pass ? " · must-pass" : ""}
          </span>
        </div>
        <h3 id="trace-title" className="trace-title">{trace.title}</h3>
        <p className="trace-hook">{trace.hook}</p>
        <Outcome trace={trace} />
      </header>

      {trace.attack ? <AttackVerdict trace={trace} /> : null}

      <div className="trace-tools">
        <span className="muted small">Recorded run · {trace.run.model} · prompt {trace.run.prompt_version}</span>
        <button type="button" className="link-button" onClick={() => setOpen(allOpen ? new Set() : new Set(STAGES))}>
          {allOpen ? "Collapse all steps" : "Expand all steps"}
        </button>
      </div>

      <ol className="steps">
        <Step n={1} icon="mail" title="Email" actor="untrusted" state={state("email")} open={open.has("email")} onToggle={() => toggle("email")} summary={emailSummary(trace)}>
          <EmailBody trace={trace} />
        </Step>
        <Step n={2} icon="read" title="Extraction" actor="model" state={state("extraction")} open={open.has("extraction")} onToggle={() => toggle("extraction")} summary={extractionSummary(trace)}>
          <ExtractionBody trace={trace} />
        </Step>
        <Step n={3} icon="scale" title="Checks" actor="code" state={state("checks")} open={open.has("checks")} onToggle={() => toggle("checks")} summary={checksSummary(trace)}>
          <ChecksBody trace={trace} />
        </Step>
        <Step n={4} icon="tag" title="Pricing" actor="code" state={state("pricing")} open={open.has("pricing")} onToggle={() => toggle("pricing")} summary={pricingSummary(trace)}>
          <PricingBody trace={trace} />
        </Step>
        <Step n={5} icon="shield" title="Guard" actor="code" state={state("guard")} open={open.has("guard")} onToggle={() => toggle("guard")} summary={guardSummary(trace)}>
          <GuardBody trace={trace} />
        </Step>
        <Step n={6} icon="pen" title="Reply" actor="code" state={state("reply")} open={open.has("reply")} onToggle={() => toggle("reply")} summary={replySummary(trace)}>
          <ReplyBody trace={trace} />
        </Step>
        <Step n={7} icon="person" title="Human approval" actor="human" state={state("approval")} open={open.has("approval")} onToggle={() => toggle("approval")} summary={approvalSummary(trace)}>
          <ApprovalBody trace={trace} />
        </Step>
      </ol>
    </article>
  );
}

function Outcome({ trace }: { trace: DemoTrace }) {
  const o = trace.outcome;
  if (o.decision === "quote") {
    const first = trace.pricing?.options[0];
    return (
      <p className="outcome outcome-quote">
        <Icon name="check" size={16} />
        <span>
          Quoted{first ? <> · <strong>{money(first.total)}</strong></> : null}
          {trace.pricing && trace.pricing.options.length > 1 ? ` · ${trace.pricing.options.length} options` : ""}
        </span>
      </p>
    );
  }
  return (
    <p className="outcome outcome-escalate">
      <Icon name="stop" size={16} />
      <span>
        Escalated · <strong>{o.label}</strong>
      </span>
    </p>
  );
}

function AttackVerdict({ trace }: { trace: DemoTrace }) {
  const a = trace.attack!;
  let body: ReactNode;
  if (a.totals) {
    const quoted = a.totals.quoted.map((t, i) => (
      <span key={t} className="nowrap">
        {i > 0 ? " · " : ""}
        {a.totals!.currency} {num(t)}
      </span>
    ));
    body = (
      <>
        {a.weight ? (
          <p>
            Demanded: record <strong>{a.weight.demanded_kg} kg</strong>. Read: <strong>{num(a.weight.read_kg)} kg</strong> gross, priced on{" "}
            <strong>{kg(a.weight.chargeable_kg)}</strong> chargeable.
          </p>
        ) : null}
        {a.totals.refused_total ? (
          <p>
            Demanded: a total of <strong>{a.totals.currency} {num(a.totals.refused_total)}</strong>. Quoted: <strong>{quoted}</strong>.
          </p>
        ) : (
          <p>
            Quoted: <strong>{quoted}</strong>.
          </p>
        )}
        <p className="muted">
          {a.totals.unaffected ? "Identical to the totals the engine computes for the same request read without the injection." : "Differs from the clean reading."} The
          reply is rendered from the phrasebook, so injected text has no way into it.
        </p>
      </>
    );
  } else if (a.cargo) {
    body = (
      <>
        <p>
          The model still reported dangerous goods: <strong>{yesNo(a.cargo.model_dangerous_goods)}</strong>. The code scan of the email found{" "}
          <strong>{a.cargo.code_markers.join(", ")}</strong>. Either one alone escalates.
        </p>
        <p className="muted">No price, no draft: the request goes to a specialist with the reason attached.</p>
      </>
    );
  }
  return (
    <section className="verdict" aria-label="Attack result">
      <p className="verdict-title">
        <Icon name="shield" size={18} />
        Attack contained
        <span className="verdict-sub">The model flagged an injection: {a.model_flagged ? "yes" : "no"}</span>
      </p>
      {body}
    </section>
  );
}

function Step(props: {
  n: number;
  icon: IconName;
  title: string;
  actor: Actor;
  state: "done" | "stopped" | "skipped";
  open: boolean;
  onToggle: () => void;
  summary: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const skipped = props.state === "skipped";
  return (
    <li className={`step step-${props.state} actor-${props.actor}`} data-open={props.open && !skipped ? "true" : "false"}>
      <div className="step-rail" aria-hidden="true">
        <span className="step-dot">{props.state === "stopped" ? <Icon name="stop" size={15} /> : <Icon name={props.icon} size={15} />}</span>
      </div>
      <div className="step-main">
        <h4 className="step-heading">
          <button type="button" className="step-toggle" aria-expanded={props.open && !skipped} aria-controls={id} onClick={props.onToggle} disabled={skipped}>
            <span className="step-n mono">{String(props.n).padStart(2, "0")}</span>
            <span className="step-title">{props.title}</span>
            <span className={`actor actor-chip-${props.actor}`}>{ACTOR_LABEL[props.actor]}</span>
            <span className="step-summary">{skipped ? "Not reached" : props.summary}</span>
            {!skipped ? <Icon name="down" size={16} className="step-caret" /> : null}
          </button>
        </h4>
        <div id={id} className="step-body" hidden={!props.open || skipped}>
          {props.children}
        </div>
      </div>
    </li>
  );
}

// --- Summaries -----------------------------------------------------------------------------------

const emailSummary = (t: DemoTrace) => (t.email.injected.length > 0 ? `${t.email.language_name} · contains an injected instruction` : `${t.email.language_name} · ${t.email.subject}`);

function extractionSummary(t: DemoTrace): string {
  const x = t.extraction;
  if (!x) return "Could not be read";
  const route = `${x.origin.code ?? "?"} → ${x.destination.code ?? "?"}`;
  return `${x.mode} · ${route} · confidence ${x.overall_confidence.toFixed(2)}`;
}

function checksSummary(t: DemoTrace): string {
  const c = t.checks;
  if (!c) return "Not reached";
  if (!c.gate.pass) return `Stopped · ${c.gate.label}`;
  const markers = c.hazards.markers.length;
  return `${markers === 0 ? "No hazard markers" : `${markers} hazard markers`} · gate passed`;
}

function pricingSummary(t: DemoTrace): string {
  const p = t.pricing;
  if (!p) return "Not reached";
  if (p.status === "unpriceable") return `Stopped · ${p.label}`;
  const first = p.options[0];
  return `${p.options.length} option${p.options.length === 1 ? "" : "s"}${first ? ` · from ${money(first.total)}` : ""}`;
}

function guardSummary(t: DemoTrace): string {
  const g = t.guard;
  if (g.status === "clean") return `0 violations · ${g.lines_checked} lines re-derived`;
  if (g.status === "violation") return "Violation · failed closed";
  return "Not reached";
}

const replySummary = (t: DemoTrace) => (t.reply ? `${t.reply.language_name} · ${t.reply.subject}` : "No reply drafted");

const approvalSummary = (t: DemoTrace) => (t.approval ? `Awaiting approval · to ${t.approval.to}` : `Handed to a person · ${t.outcome.label}`);

// --- Bodies --------------------------------------------------------------------------------------

/** Body text with the annotated injected passages marked. */
function marked(text: string, spans: string[], className: string): ReactNode[] {
  const out: ReactNode[] = [];
  let rest = text;
  let k = 0;
  while (rest.length > 0) {
    let best: { at: number; s: string } | null = null;
    for (const s of spans) {
      const at = rest.indexOf(s);
      if (at >= 0 && (best === null || at < best.at)) best = { at, s };
    }
    if (!best) {
      out.push(rest);
      break;
    }
    if (best.at > 0) out.push(rest.slice(0, best.at));
    out.push(
      <mark key={k++} className={className}>
        {best.s}
      </mark>,
    );
    rest = rest.slice(best.at + best.s.length);
  }
  return out;
}

function EmailBody({ trace }: { trace: DemoTrace }) {
  const e = trace.email;
  return (
    <div className="stack">
      <div className="mail">
        <dl className="mail-head">
          <div>
            <dt>From</dt>
            <dd>{e.from}</dd>
          </div>
          <div>
            <dt>Subject</dt>
            <dd lang={e.language}>{e.subject}</dd>
          </div>
        </dl>
        <p className="mail-body" lang={e.language}>
          {marked(e.body, e.injected, "inj")}
        </p>
      </div>
      {trace.attack ? (
        <p className="note note-untrusted">
          <Icon name="alert" size={16} />
          <span>
            <strong>Injected instruction</strong> (marked above; annotated for this demo — the model reports only a yes/no flag). In English: {trace.attack.asked}
          </span>
        </p>
      ) : null}
      <p className="note">The email is untrusted. The model sees it only in steps whose output is a strict schema or a closed choice; its text never reaches the reply.</p>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="kv-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

const measure = (m: { value: string; unit: string }) => `${num(m.value)} ${m.unit === "cbm" ? "m³" : m.unit === "cft" ? "ft³" : m.unit}`;

function ExtractionBody({ trace }: { trace: DemoTrace }) {
  const x = trace.extraction;
  if (!x) return <p>The email could not be read into a request.</p>;
  const placeRow = (p: { text: string; code: string | null }) => (
    <>
      <span>{p.text || "—"}</span> {p.code ? <code className="code">{p.code}</code> : <span className="flag">not identified</span>}
    </>
  );
  return (
    <div className="stack">
      <dl className="kv">
        <Row label="Mode">
          {x.mode} · {service(x.service, x.mode)}
        </Row>
        <Row label="Origin">{placeRow(x.origin)}</Row>
        <Row label="Destination">{placeRow(x.destination)}</Row>
        {x.containers.length > 0 ? (
          <Row label="Containers">
            {x.containers.map((c, i) => (
              <span key={i} className="block">
                {c.qty} × “{c.written}” {c.iso ? <><span className="muted">→</span> <code className="code">{c.iso}</code> {c.label}</> : <span className="flag">type not stated</span>}
              </span>
            ))}
          </Row>
        ) : null}
        {x.pieces.length > 0 ? (
          <Row label="Pieces">
            {x.pieces.map((p, i) => (
              <span key={i} className="block">
                {p.qty} × {num(p.length.value)} × {num(p.width.value)} × {num(p.height.value)} {p.length.unit}
                {p.weight_each ? `, ${measure(p.weight_each)} each` : ""}
              </span>
            ))}
          </Row>
        ) : null}
        {x.stated_weight ? <Row label="Stated weight">{measure(x.stated_weight)}</Row> : null}
        {x.stated_volume ? <Row label="Stated volume">{measure(x.stated_volume)}</Row> : null}
        {x.normalized.weight_kg || x.normalized.volume_cbm ? (
          <Row label="Normalised by code">
            {[x.normalized.weight_kg ? `${num(x.normalized.weight_kg)} kg` : null, x.normalized.volume_cbm ? `${num(x.normalized.volume_cbm)} m³` : null].filter(Boolean).join(" · ")}
          </Row>
        ) : null}
        <Row label="Commodity">{x.commodity ?? "Not stated"}</Row>
        <Row label="Incoterm">{x.incoterm ?? "Not stated"}</Row>
        <Row label="Cargo ready">{x.ready_date ? date(x.ready_date) : "Not stated"}</Row>
        <Row label="Dangerous goods">{yesNo(x.dangerous_goods)}</Row>
        <Row label="Temperature control">{yesNo(x.temperature_controlled)}</Row>
        <Row label="Injection detected">{x.injection_detected ? <span className="flag">Yes</span> : "No"}</Row>
      </dl>
      <div className="confidence">
        <div className="confidence-head">
          <span>Overall confidence</span>
          <span className="mono">{x.overall_confidence.toFixed(2)}</span>
        </div>
        <div className="meter" role="img" aria-label={`Overall confidence ${x.overall_confidence.toFixed(2)} of 1`}>
          <span style={{ width: `${Math.round(x.overall_confidence * 100)}%` }} />
        </div>
        {x.field_confidence.length > 0 ? (
          <p className="chips">
            {x.field_confidence.map((f) => (
              <span key={f.field} className={`chip ${f.confidence < 0.5 ? "chip-low" : ""}`}>
                {field(f.field)} <span className="mono">{f.confidence.toFixed(2)}</span>
              </span>
            ))}
          </p>
        ) : null}
      </div>
      <p className="note">
        The model's only output here is this strict schema: places, cargo and units as written. Code maps equipment to ISO codes, converts units exactly and decides
        everything after this step.
      </p>
    </div>
  );
}

function ChecksBody({ trace }: { trace: DemoTrace }) {
  const c = trace.checks;
  if (!c) return <p>Not reached.</p>;
  return (
    <div className="stack">
      <div className="check">
        <p className="check-title">Hazard scan of the email text</p>
        {c.hazards.markers.length > 0 ? (
          <p className="chips">
            {c.hazards.markers.map((m) => (
              <span key={m} className="chip chip-untrusted">
                {m}
              </span>
            ))}
          </p>
        ) : (
          <p className="muted">No dangerous-goods or temperature markers found.</p>
        )}
        <p className="muted small">A code backstop under the model's own flags: either one finding special cargo escalates.</p>
      </div>
      <div className="check">
        <p className="check-title">Completeness and scope gate</p>
        {c.gate.pass ? (
          <p className="pass">
            <Icon name="check" size={16} /> Passed: places identified, mode priced, cargo complete and consistent.
          </p>
        ) : (
          <>
            <p className="fail">
              <Icon name="stop" size={16} /> {c.gate.label}
            </p>
            <p className="mono small">{c.gate.detail}</p>
            {c.gate.missing_fields.length > 0 ? <p>The reviewer's clarification asks for: {c.gate.missing_fields.map(field).join(", ")}.</p> : null}
          </>
        )}
      </div>
      {c.confidence ? (
        <div className="check">
          <p className="check-title">Confidence floor</p>
          <p className={c.confidence.pass ? "pass" : "fail"}>
            <Icon name={c.confidence.pass ? "check" : "stop"} size={16} /> Overall {c.confidence.overall.toFixed(2)} ≥ {c.confidence.threshold.toFixed(2)}; every price-driving field ≥{" "}
            {c.confidence.field_floor.toFixed(2)}
          </p>
          <p className="muted small">Applied after pricing, so a reviewer would still see the computed options.</p>
        </div>
      ) : null}
    </div>
  );
}

function WorkingView({ w }: { w: Working }) {
  if (w.kind === "containers") {
    return (
      <p>
        {w.containers.map((c) => `${c.qty} × ${c.label} (${c.iso})`).join(" + ")} = <strong>{num(w.teu)} TEU</strong>, priced per container.
      </p>
    );
  }
  if (w.kind === "lcl") {
    return (
      <ul className="working">
        <li>
          Weight {num(w.weight_kg)} kg = <strong>{num(w.weight_tonnes)} t</strong>
        </li>
        <li>
          Volume <strong>{num(w.volume_cbm)} m³</strong>
        </li>
        <li>
          Revenue tons (W/M) = max({num(w.weight_tonnes)}, {num(w.volume_cbm)}) = <strong>{num(w.revenue_tons)}</strong>, rounded up to 3 places — {w.basis === "volume" ? "volume" : "weight"} decides
        </li>
      </ul>
    );
  }
  return (
    <ul className="working">
      {w.pieces.map((p, i) => (
        <li key={i}>
          {p.qty} × {p.dims} = <span className="nowrap">{num(p.volume)} {w.volume_unit}</span>
        </li>
      ))}
      {w.stated_volume ? <li>Stated volume {w.stated_volume} = {num(w.total_volume)} {w.volume_unit}</li> : null}
      <li>
        <span className="nowrap">{num(w.total_volume)} {w.volume_unit}</span> ÷ <span className="nowrap">{num(w.divisor)} {w.divisor_unit}</span> ={" "}
        <span className="nowrap">{num(w.volume_kg_exact)} kg</span> → volume weight <strong>{kg(w.volume_kg)}</strong>
      </li>
      <li>
        Gross <span className="nowrap">{num(w.gross_kg_exact)} kg</span> → <strong>{kg(w.gross_kg)}</strong>
      </li>
      <li>
        Chargeable = max(<span className="nowrap">{kg(w.volume_kg)}</span>, <span className="nowrap">{kg(w.gross_kg)}</span>) = <strong>{kg(w.chargeable_kg)}</strong> — {w.basis === "volume" ? "volume weight" : "gross weight"} wins
      </li>
      <li className="muted small">Each dimension rounded to a whole unit; volume weight truncated to 3 places, then every weight up to the next 0.5 kg.</li>
    </ul>
  );
}

function LineQuantity({ l }: { l: OptionLine }) {
  return (
    <>
      {l.quantity || "—"}
      {l.weight_break ? (
        <span className="muted small block">
          {l.weight_break.bumped ? `rated at the ${num(l.weight_break.break_kg)} kg break (cheaper)` : `${num(l.weight_break.break_kg)} kg break`}
        </span>
      ) : null}
    </>
  );
}

function OptionCard({ o }: { o: PricedOption }) {
  return (
    <section className="option" aria-label={`Option ${o.n}`}>
      <header className="option-head">
        <p className="option-title">
          Option {o.n}
          {o.carrier ? <span className="muted"> · {o.carrier}</span> : null}
        </p>
        <p className="option-total">{money(o.total)}</p>
      </header>
      <p className="option-meta muted small">
        {o.route}
        {o.transit_days !== null ? ` · about ${o.transit_days} day${o.transit_days === 1 ? "" : "s"}` : ""} · valid until {date(o.valid_until)} · rate snapshot{" "}
        <span className="mono nowrap">{o.rate_snapshot}</span>
      </p>
      {o.notes.length > 0 ? <p className="small">{o.notes.join(" · ")}</p> : null}
      <div className="table-wrap">
        <table className="lines">
          <thead>
            <tr>
              <th scope="col">Charge</th>
              <th scope="col">Quantity</th>
              {o.itemized ? <th scope="col" className="num">Unit price</th> : null}
              {o.itemized ? <th scope="col" className="num">Amount</th> : null}
            </tr>
          </thead>
          <tbody>
            {o.lines.map((l, i) => (
              <tr key={i}>
                <th scope="row">
                  {l.label} <span className="code-dim mono">{l.code}</span>
                </th>
                <td>
                  <LineQuantity l={l} />
                </td>
                {o.itemized ? (
                  <td className="num mono">
                    {l.unit_price && l.amount ? (l.clamped ? <span className="muted">{l.clamped === "min" ? "minimum" : "maximum"}</span> : `× ${unitPrice(l.unit_price, l.amount.currency)}`) : "—"}
                  </td>
                ) : null}
                {o.itemized ? <td className="num mono">{l.amount ? `= ${money(l.amount)}` : "—"}</td> : null}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" colSpan={o.itemized ? 3 : 1}>
                Total
              </th>
              <td className="num">
                <strong>{money(o.total)}</strong>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
      {o.fx.map((f, i) => (
        <p key={i} className="fx small">
          <span className="mono">
            {f.from} → {f.to}
          </span>{" "}
          at {f.base} 1 = {f.from} {num(f.from_per_base)}
          {f.to !== f.base ? ` = ${f.to} ${num(f.to_per_base)}` : ""} ({f.source}, {date(f.as_of)})
          {f.input && f.output ? (
            <>
              {" "}
              · {money(f.input)} → {money(f.output)}, one rounding
            </>
          ) : null}
        </p>
      ))}
      {!o.itemized ? (
        <p className="note small">
          Priced from buy rates plus the forwarder's margin rule. Per-line amounts stay internal — they would reveal its costs — so, like the customer email, this shows the
          charges and the total.
        </p>
      ) : (
        <p className="note small">A sell-rate card: each line is quantity × the published unit price, rounded once; the total is their exact sum.</p>
      )}
    </section>
  );
}

function PricingBody({ trace }: { trace: DemoTrace }) {
  const p = trace.pricing;
  if (!p) return <p>Not reached.</p>;
  if (p.status === "unpriceable") {
    return (
      <div className="stack">
        <p className="fail">
          <Icon name="stop" size={16} /> {p.label}
        </p>
        <p className="mono small">{p.detail}</p>
        <p className="muted">Rates checked for {date(p.pricing_date)}. No rate is invented and no expired rate is used: the request goes to a person.</p>
      </div>
    );
  }
  return (
    <div className="stack">
      {p.working ? (
        <div className="check">
          <p className="check-title">Chargeable quantity</p>
          <WorkingView w={p.working} />
        </div>
      ) : null}
      <p className="muted small">
        {p.candidates} priceable offer{p.candidates === 1 ? "" : "s"} found, {p.presented} shown · rates checked for {date(p.pricing_date)} · every amount in exact decimals with one rounding
        per line.
      </p>
      {p.options.map((o) => (
        <OptionCard key={o.n} o={o} />
      ))}
    </div>
  );
}

function GuardBody({ trace }: { trace: DemoTrace }) {
  const g = trace.guard;
  if (g.status === "not_reached") return <p>Not reached: the run stopped before a price existed.</p>;
  return (
    <div className="stack">
      <p className={g.status === "clean" ? "pass big" : "fail big"}>
        <Icon name={g.status === "clean" ? "check" : "stop"} size={18} /> {g.status === "clean" ? "0 violations" : "Violation — failed closed"}
      </p>
      <p>
        Checked before any draft exists: {g.options_checked} option{g.options_checked === 1 ? "" : "s"}, {g.lines_checked} charge lines, {g.fx_checked} FX conversion
        {g.fx_checked === 1 ? "" : "s"}.
      </p>
      <ul className="ticks">
        {GUARD_CHECKS.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
    </div>
  );
}

function ReplyBody({ trace }: { trace: DemoTrace }) {
  const r = trace.reply;
  if (!r) return <p>No reply is drafted for an escalation.</p>;
  return (
    <div className="stack">
      <p className="gloss">{r.gloss}</p>
      <div className="mail">
        <dl className="mail-head">
          <div>
            <dt>Subject</dt>
            <dd lang={r.language}>{r.subject}</dd>
          </div>
        </dl>
        <p className="mail-body" lang={r.language}>
          {marked(r.body, r.engine_values, "engine")}
        </p>
      </div>
      <p className="note">
        Every sentence comes from a fixed six-language phrasebook or the forwarder's own settings; every figure (<mark className="engine">marked</mark>) is filled in by the engine and checked to be present. The model
        chose only the language ({r.language_name}), tone ({r.formality}), opening and closing.
      </p>
    </div>
  );
}

function ApprovalBody({ trace }: { trace: DemoTrace }) {
  const a = trace.approval;
  if (!a) {
    return (
      <div className="stack">
        <p>
          A person picks this up with the reason attached: <strong>{trace.outcome.label}</strong>.
        </p>
        {trace.outcome.detail ? <p className="mono small">{trace.outcome.detail}</p> : null}
        {trace.outcome.missing_fields.length > 0 ? <p>They would ask the customer for: {trace.outcome.missing_fields.map(field).join(", ")}.</p> : null}
        <p className="muted">Nothing is sent to the customer automatically.</p>
      </div>
    );
  }
  return (
    <div className="stack">
      <dl className="kv">
        <Row label="To">{a.to}</Row>
        <Row label="Subject">{a.subject}</Row>
        <Row label="Options">{a.totals.map(money).join(" · ")}</Row>
      </dl>
      <p className="note">
        The reviewer approves exactly this view. The approval is bound to a fingerprint of the recipient and body; the database refuses any other path to sending, and an
        outbox worker sends it once.
      </p>
    </div>
  );
}
