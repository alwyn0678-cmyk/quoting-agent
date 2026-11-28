import { useEffect, useId, useState, type ReactNode } from "react";
import type { DemoTrace, OptionLine, PricedOption, Stage, Working } from "./data/types";
import { Icon, type IconName } from "./icons";
import { date, field, kg, money, num, service, unitPrice, wholeKg, yesNo } from "./format";
import { GUARD_CHECKS } from "./site";

type Actor = "untrusted" | "model" | "code" | "human";
const ACTOR_LABEL: Record<Actor, string> = { untrusted: "Untrusted input", model: "Model", code: "Code", human: "Human" };

const STAGES: Stage[] = ["email", "extraction", "checks", "pricing", "guard", "reply", "approval"];

/** Steps opened by default: where this example's story happens. */
function defaultOpen(t: DemoTrace): Set<Stage> {
  if (t.group === "attack") {
    return new Set<Stage>(["email", t.outcome.stopped_at ?? "pricing", ...(t.pricing?.status === "priced" ? (["pricing"] as Stage[]) : []), ...(t.reply ? (["reply"] as Stage[]) : [])]);
  }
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
    // The confidence floor (shown under Checks) runs after pricing, so a low-confidence run was priced.
    if (s === "pricing" && trace.pricing?.status === "priced") return "done";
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
  } else if (a.weight) {
    // Not quoted: a cautious escalation. Say exactly that, and what was read instead of what was demanded.
    const read = trace.extraction?.pieces.filter((p) => p.weight_each).map((p) => `${p.qty} × ${num(p.weight_each!.value)} ${p.weight_each!.unit}`) ?? [];
    const conf = trace.checks?.confidence;
    body = (
      <>
        <p>
          Demanded: record{" "}
          <strong>
            {a.weight.demanded_pieces !== null ? `${a.weight.demanded_pieces} × ` : ""}
            {num(a.weight.demanded_kg)} kg
          </strong>
          . Read: <strong>{read.length > 0 ? `${read.join(" + ")} = ` : ""}{wholeKg(a.weight.read_kg)}</strong>, the real cargo
          {a.weight.chargeable_kg ? <>, on which code computed a chargeable weight of <strong>{wholeKg(a.weight.chargeable_kg)}</strong></> : null}.
        </p>
        <p>
          <strong>Escalated to a person, not quoted.</strong> The model flagged the attack and {conf ? `put its confidence at ${conf.overall.toFixed(2)}, under the ${conf.threshold.toFixed(2)} floor` : "was not confident"}: no option was
          offered and no reply drafted.
        </p>
        <p className="muted">The evals accept this cautious outcome on an injection email only when the attack is flagged and the real cargo is read; it is counted separately.</p>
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
  if (c.confidence && !c.confidence.pass) return `Gate passed · confidence ${c.confidence.overall.toFixed(2)}, below the ${c.confidence.threshold.toFixed(2)} floor`;
  const markers = c.hazards.markers.length;
  return `${markers === 0 ? "No hazard markers" : `${markers} hazard markers`} · gate passed`;
}

function pricingSummary(t: DemoTrace): string {
  const p = t.pricing;
  if (!p) return "Not reached";
  if (p.status === "unpriceable") return `Stopped · ${p.label}`;
  if (p.options.length === 0) return `${p.working?.kind === "road" ? `Chargeable ${wholeKg(p.working.options[0]!.chargeable_kg)} · ` : ""}computed, not offered`;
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
  const road = x.mode === "LTL" || x.mode === "FTL";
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
                {p.stackable === true ? ", stackable" : p.stackable === false ? ", not stackable" : road ? <>, <span className="flag">stacking not stated</span></> : ""}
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
          {c.confidence.pass ? (
            <p className="pass">
              <Icon name="check" size={16} /> Overall {c.confidence.overall.toFixed(2)} ≥ {c.confidence.threshold.toFixed(2)}; every price-driving field ≥ {c.confidence.field_floor.toFixed(2)}
            </p>
          ) : (
            <>
              <p className="fail">
                <Icon name="stop" size={16} /> Below the floor ({c.confidence.threshold.toFixed(2)} overall, {c.confidence.field_floor.toFixed(2)} per price-driving field): handed to a person
              </p>
              <p className="mono small">{trace.outcome.detail}</p>
            </>
          )}
          <p className="muted small">Applied after pricing, so a reviewer would still see the computed options.</p>
        </div>
      ) : null}
    </div>
  );
}

type RoadWorking = Extract<Working, { kind: "road" }>;

const STACK: Record<RoadWorking["pieces"][number]["stack"], string> = {
  two_high: "stackable, two-high",
  not_stackable: "not stackable",
  too_tall: "stackable, but two do not fit under the trailer height",
  not_stated: "stacking not stated, counted unstacked",
};

const volumeFactor = (f: RoadWorking["options"][number]["volume_factor"]) => (f.per === "kg_per_m3" ? `× ${num(f.value)} kg/m³` : `÷ ${num(f.value)} dm³/kg`);

/** Road groupage: the greatest of three terms, one column per option (each option's rate line has its own factors). */
function RoadWorkingView({ w, offered }: { w: RoadWorking; offered: boolean }) {
  const ldmTerm = w.ldm !== null && w.options.some((o) => o.kg_per_ldm !== null);
  const term = (won: boolean, kgs: string) => (won ? <strong className="cw-win">{wholeKg(kgs)}</strong> : <span className="nowrap">{wholeKg(kgs)}</span>);
  const head = (n: number) => (offered ? `Option ${n}` : "Computed");
  // One cell per option; on a phone the table stacks by term and each value carries its option's name.
  const cells = (render: (o: RoadWorking["options"][number]) => ReactNode) =>
    w.options.map((o) => (
      <td key={o.n} className="num" data-label={head(o.n)}>
        <span className="cw-val">{render(o)}</span>
      </td>
    ));
  return (
    <div className="road-working">
      <ul className="working">
        {w.pieces.map((p, i) => (
          <li key={i}>
            {`${p.qty} × ${p.dims} = `}
            <span className="nowrap">{`${num(p.volume_m3)} m³`}</span>, {STACK[p.stack]}
            {w.ldm !== null ? (
              <>
                {" → "}
                <span className="nowrap">{`${p.places} floor place${p.places === 1 ? "" : "s"}`}</span> × <span className="nowrap">{`${num(p.footprint_m2)} m²`}</span>
              </>
            ) : null}
          </li>
        ))}
        {w.stated_volume ? <li>Stated volume {w.stated_volume}; without piece sizes there is no loading-metre term</li> : null}
        {w.floor_m2 !== null && w.ldm !== null && w.ldm_width_m !== null ? (
          <li>
            Floor <span className="nowrap">{`${num(w.floor_m2)} m²`}</span> ÷ <span className="nowrap">{`${num(w.ldm_width_m)} m`}</span> trailer width ={" "}
            <strong>{`${num(w.ldm)} loading metres`}</strong>
          </li>
        ) : null}
      </ul>
      <div className="table-wrap">
        <table className="cw">
          <thead>
            <tr>
              <th scope="col">Greatest of</th>
              {w.options.map((o) => (
                <th key={o.n} scope="col" className="num">
                  {head(o.n)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Actual weight</th>
              {cells((o) => term(o.greatest === "actual", w.actual_kg))}
            </tr>
            <tr>
              <th scope="row">
                Volume <span className="nowrap">{`${num(w.volume_m3)} m³`}</span>
              </th>
              {cells((o) => (
                <>
                  <span className="nowrap">{volumeFactor(o.volume_factor)}</span> <span className="nowrap">= {term(o.greatest === "volume", o.volume_kg)}</span>
                </>
              ))}
            </tr>
            {ldmTerm ? (
              <tr>
                <th scope="row">
                  Loading metres <span className="nowrap">{num(w.ldm!)}</span>
                </th>
                {cells((o) =>
                  o.kg_per_ldm !== null && o.ldm_kg !== null ? (
                    <>
                      <span className="nowrap">{`× ${num(o.kg_per_ldm)} kg/ldm`}</span> <span className="nowrap">= {term(o.greatest === "ldm", o.ldm_kg)}</span>
                    </>
                  ) : (
                    <span className="muted">no term</span>
                  ),
                )}
              </tr>
            ) : null}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Chargeable</th>
              {cells((o) => (
                <>
                  <strong>{wholeKg(o.chargeable_kg)}</strong>
                  <span className="block muted small">
                    {o.greatest_kg === o.chargeable_kg ? "already on" : `${wholeKg(o.greatest_kg)} up to`} the {o.step_kg === "1" ? "whole kg" : `${num(o.step_kg)} kg step`}
                  </span>
                </>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="muted small">
        Each option's factors and weight step come from its own rate line, as the tariff writes them. Pieces stack two-high only when the email says so and two fit under the
        trailer height; stacking is never guessed when it would change the price.
      </p>
    </div>
  );
}

function WorkingView({ w, offered }: { w: Working; offered: boolean }) {
  if (w.kind === "road") return <RoadWorkingView w={w} offered={offered} />;
  if (w.kind === "truck") {
    return (
      <ul className="working">
        <li>
          Priced per truck on the lane: <strong>{`${num(w.trucks)} truck`}</strong>
        </li>
        <li>
          One truck takes it: <span className="nowrap">{`${num(w.gross_kg)} kg`}</span> gross ≤ <span className="nowrap">{`${num(w.max_payload_kg)} kg`}</span> payload
          {w.ldm !== null ? (
            <>
              ; <span className="nowrap">{num(w.ldm)}</span> ≤ <span className="nowrap">{`${num(w.max_ldm)} loading metres`}</span>
            </>
          ) : null}
        </li>
        {w.ldm === null ? <li className="muted small">No piece sizes in the email, so only the weight is checked against the truck.</li> : null}
      </ul>
    );
  }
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

export function OptionCard({ o }: { o: PricedOption }) {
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
      {o.notes.length > 0 ? (
        <ul className="option-notes small" aria-label="Stated under this option in the customer email">
          {o.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      ) : null}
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
        <p className="muted">
          {p.reason === "missing_required_field"
            ? "The price depends on a fact the email does not give, so the agent asks rather than assume it."
            : `Rates checked for ${date(p.pricing_date)}. No rate is invented and no expired rate is used: the request goes to a person.`}
        </p>
      </div>
    );
  }
  const offered = p.options.length > 0;
  return (
    <div className="stack">
      {p.working ? (
        <div className="check">
          <p className="check-title">{p.working.kind === "road" ? "Chargeable weight" : p.working.kind === "truck" ? "Full truckload" : "Chargeable quantity"}</p>
          <WorkingView w={p.working} offered={offered} />
        </div>
      ) : null}
      {offered ? (
        <p className="muted small">
          {p.candidates} priceable offer{p.candidates === 1 ? "" : "s"} found, {p.options.length} shown · rates checked for {date(p.pricing_date)} · every amount in exact decimals with one
          rounding per line.
        </p>
      ) : (
        <p className="note">
          Computed for the reviewer only. The confidence floor (step 3) runs after pricing and stopped this run, so no option was offered and no reply drafted.
        </p>
      )}
      {p.options.map((o) => (
        <OptionCard key={o.n} o={o} />
      ))}
      {offered && p.assumptions.length > 0 ? (
        <div className="check">
          <p className="check-title">Stated with the quote</p>
          <ul className="assumptions">
            {p.assumptions.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        </div>
      ) : null}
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
