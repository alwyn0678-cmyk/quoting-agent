import Link from "next/link";
import type { DiffBucket, DiffQuery, DiffRowView, ImportView, RibbonTable, SnapshotView } from "../../../src/lib/rates";
import {
  BUCKET_PARAM, DIFF_FIRST_ROWS, LANES_ALL, diffPager, diffSummary, formatDeltaPct, reviewMode, supersessionNote, supersessionRows,
} from "../../../src/lib/rates";
import { carrierCards, dateRange, equipmentLabel, importStanding, spineSteps, stampUtc, type SpineStep } from "../../../src/lib/rate-display";
import { issueLabel } from "../../../src/lib/format";
import type { Role } from "../../../src/lib/roles";
import { Icon } from "../Icon";
import { CellRef } from "../RateParts";
import { ReviewStateProvider } from "./ReviewState";
import { AckCount, ActivateControls, BlockingRows, CellCard, EndDateField, PhoneActivateBar, WarningRows } from "./ReviewParts";

/**
 * One rate import's review — the C mockup: the file, then four steps on a spine (read · reconciled · diffed · the
 * reviewer's), and an inspector with the selected issue's cell and the activation. Everything here comes from
 * rate_import_report (migration 0042), which returns no amount: the diff shows the database's Δ% and the source cell
 * only. A viewer sees the same report without controls (the RPCs refuse a viewer anyway).
 */

const BUCKET: Record<DiffBucket, { cls: string; text: string }> = {
  CHANGED: { cls: "wrn", text: "Changed" },
  ADDED: { cls: "acc", text: "Added" },
  REMOVED: { cls: "dng", text: "Removed" },
  VALIDITY_ONLY: { cls: "pl", text: "Validity" },
};
const BUCKET_FILTERS: { key: DiffBucket | "ALL"; text: string }[] = [
  { key: "ALL", text: "all" },
  { key: "CHANGED", text: "changed" },
  { key: "ADDED", text: "added" },
  { key: "REMOVED", text: "removed" },
  { key: "VALIDITY_ONLY", text: "validity only" },
];
/** A link to one view of the diff (bucket, page, lane cap); `undefined` keeps the current value. */
type DiffHref = (to: Partial<DiffQuery> & { all?: boolean }) => string;
const DOT_TEXT = { on: "in this sheet", off: "not offered on this lane", dropped: "dropped — in the active snapshot, not in this sheet" } as const;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function StepIx({ step, n }: { step: SpineStep; n: number }) {
  return (
    <span className={`ri-ix ${step.state}`} aria-hidden>
      {step.state === "done" ? <Icon name="check" size={13} /> : step.state === "fail" ? <Icon name="x" size={13} /> : n}
    </span>
  );
}

function Ribbon({ t, multi }: { t: RibbonTable; multi: boolean }) {
  const label = multi ? `${t.sheet} · table ${t.table}` : null;
  if (t.compact) return null;
  return (
    <div className="ri-rib-w">
      {label ? <div className="ri-rib-l">{label}</div> : null}
      <ol className="ri-rib" aria-label={`Source rows${label ? ` of ${label}` : ""}: one cell per row`}>
        {t.cells.map((c, i) => {
          const what = c.kind === "mapped" ? plural(c.lines ?? 0, "rate line") : c.kind === "skipped" ? `skipped (${c.label ?? "skipped"})` : `rejected (${issueLabel(c.label ?? "")})`;
          const title = `${c.row === null ? "A row" : `Row ${c.row}`}: ${what}${c.via ? ` — located by the issue at ${c.via}` : ""}`;
          return (
            <li key={i} className={`ri-rc ${c.kind}`} title={title}>
              <span className="mono">{c.row ?? "·"}</span>
              <b>{c.kind === "mapped" ? c.lines : c.kind === "skipped" ? c.label : "rejected"}</b>
              <span className="sr-only">{title}</span>
            </li>
          );
        })}
      </ol>
      {!t.exact ? <p className="ri-rib-n">Rows without a number: the import records how many were skipped or rejected, not which — no row is guessed.</p> : null}
    </div>
  );
}

function CompactBar({ t }: { t: RibbonTable & { counts: { mapped: number; skipped: number; rejected: number } } }) {
  const total = t.counts.mapped + t.counts.skipped + t.counts.rejected || 1;
  return (
    <div className="ri-prog" role="img" aria-label={`${t.sheet}: ${t.counts.mapped} mapped, ${t.counts.skipped} skipped, ${t.counts.rejected} rejected`}>
      <i className="mapped" style={{ width: `${(100 * t.counts.mapped) / total}%` }} />
      <i className="skipped" style={{ width: `${(100 * t.counts.skipped) / total}%` }} />
      <i className="rejected" style={{ width: `${(100 * t.counts.rejected) / total}%` }} />
    </div>
  );
}

function Reconciled({ view }: { view: ImportView }) {
  const r = view.reconciliation;
  if (!r) return <p className="ri-warn-p">The stored reconciliation could not be read — re-run the import.</p>;
  const z = (n: number | null) => (n === 0 ? " z" : "");
  return (
    <>
      <div className="ri-totals" aria-label={`${r.source_rows} rows equals ${r.mapped} mapped plus ${r.skipped} skipped plus ${r.rejected} rejected, giving ${r.lines ?? "an unknown number of"} rate lines`}>
        <b className="num">{r.source_rows}</b>
        <span>rows</span>
        <i>=</i>
        <b className={`num${z(r.mapped)}`}>{r.mapped}</b>
        <span>mapped</span>
        <i>+</i>
        <b className={`num${z(r.skipped)}`}>{r.skipped}</b>
        <span>skipped</span>
        <i>+</i>
        <b className={`num${z(r.rejected)}`}>{r.rejected}</b>
        <span>rejected</span>
        <i>→</i>
        <b className="num res">{r.lines ?? "—"}</b>
        <span>rate lines</span>
      </div>
      {view.ribbon.map((t) =>
        t.compact ? (
          <CompactBar key={`${t.sheet}-${t.table}`} t={{ ...t, counts: r.tables.find((x) => x.sheet === t.sheet && x.table === t.table) ?? { mapped: 0, skipped: 0, rejected: 0 } }} />
        ) : (
          <Ribbon key={`${t.sheet}-${t.table}`} t={t} multi={view.ribbon.length > 1} />
        ),
      )}
      {r.tables.some((t) => t.skipped_by_reason.length > 0 || t.rejected_by_code.length > 0) ? (
        <p className="ri-why">
          {r.tables.flatMap((t) => [
            ...t.skipped_by_reason.map(([k, n]) => `${plural(n, "row")} skipped: ${k}`),
            ...t.rejected_by_code.map(([k, n]) => `${plural(n, "row")} rejected: ${issueLabel(k)}`),
          ]).join(" · ")}
        </p>
      ) : null}
    </>
  );
}

function Coverage({ view, hrefFor, lanes }: { view: ImportView; hrefFor: DiffHref; lanes: number }) {
  const cards = carrierCards(view);
  if (cards.length === 0) return null;
  const shown = view.diff?.coverage.length ?? 0;
  const total = view.diff?.coverage_total ?? shown;
  const grid = (n: number) => ({ gridTemplateColumns: `minmax(0, 1fr) repeat(${n}, 30px)` });
  return (
    <div className="ri-cars">
      {cards.map((c) => (
        <section className="ri-car" key={`${c.mode}-${c.carrier}`} aria-label={`${c.carrier} lane coverage`}>
          <h4>
            <span className="ri-car-n">{c.carrier}</span>
            {c.rows ? <small>{c.rows}</small> : null}
          </h4>
          <div className="ri-ll hd" style={grid(c.columns.length)} aria-hidden>
            <span>Lane</span>
            {c.columns.map((e) => (
              <span key={e} title={e}>
                {equipmentLabel(e).replace(/ RF$/, "R")}
              </span>
            ))}
          </div>
          <ul className="ri-lanes">
            {c.lanes.map((l) => (
              <li key={`${l.origin}-${l.destination}`} className={`ri-ll ${l.status}`} style={grid(c.columns.length)}>
                <span className="lane">
                  {l.status === "dropped" ? <Icon name="x" size={10} className="drop-x" /> : null}
                  <span className="lane-t">
                    {l.origin} → {l.destination}
                  </span>
                  {!c.fresh && l.status === "added" ? <em className="st added">new</em> : null}
                  <span className="sr-only">
                    {l.status === "dropped"
                      ? ": lane dropped — in the active snapshot, not in this sheet"
                      : l.status === "changed"
                        ? ": its equipment differs from the active snapshot's"
                        : l.status === "added" && !c.fresh
                          ? ": a new lane"
                          : ""}
                  </span>
                </span>
                {l.dots.map((d) => (
                  <span key={d.code} className="ri-dot">
                    <i className={d.state} aria-hidden title={`${equipmentLabel(d.code)}: ${DOT_TEXT[d.state]}`} />
                    <span className="sr-only">{`${equipmentLabel(d.code)}: ${DOT_TEXT[d.state]}`}</span>
                  </span>
                ))}
              </li>
            ))}
          </ul>
          <div className="ri-cg">
            {c.charges}
            {c.included ? ` · ${c.included}` : ""}
          </div>
        </section>
      ))}
      {total > shown ? (
        <p className="ri-lanes-more">
          Showing {shown} of {total} lanes{lanes >= LANES_ALL ? ` (the first ${LANES_ALL})` : ""}.{" "}
          {lanes < LANES_ALL ? (
            <Link href={hrefFor({ lanes: LANES_ALL })} scroll={false}>
              Show all lanes
            </Link>
          ) : null}
        </p>
      ) : null}
      {cards.some((c) => c.lanes.some((l) => l.status === "dropped" || l.dots.some((d) => d.state === "dropped"))) ? (
        <p className="ri-legend" aria-hidden>
          <span>
            <i className="on" /> in this sheet
          </span>
          <span>
            <i className="off" /> not offered on the lane
          </span>
          <span>
            <i className="dropped" /> in the active snapshot, dropped here
          </span>
          <span>
            <Icon name="x" size={10} className="drop-x" />
            <s>DEBRV → SGSIN</s> a lane this sheet drops
          </span>
        </p>
      ) : null}
    </div>
  );
}

const laneText = (r: DiffRowView) => `${r.origin ?? "?"} → ${r.destination ?? "?"}`;

function DiffRows({ view, query, hrefFor }: { view: ImportView; query: DiffQuery; hrefFor: DiffHref }) {
  const diff = view.diff!;
  const counts = diff.row_counts ?? { ADDED: diff.counts.ADDED, REMOVED: diff.counts.REMOVED, CHANGED: diff.counts.CHANGED, VALIDITY_ONLY: diff.counts.VALIDITY_ONLY };
  const all = counts.CHANGED + counts.ADDED + counts.REMOVED + counts.VALIDITY_ONLY;
  if (all === 0) return <p className="ri-quiet">No line changes against the active snapshot.</p>;
  const current: DiffBucket | "ALL" = query.bucket === "all" ? "ALL" : (Object.keys(BUCKET_PARAM) as DiffBucket[]).find((k) => BUCKET_PARAM[k] === query.bucket) ?? "ALL";
  const first = query.offset === 0 && query.limit === DIFF_FIRST_ROWS;
  const page = diffPager(diff.rows_total, query.offset, query.limit);
  // a first sheet (every line added) is read through the coverage cards; its line list stays one click away
  const addedOnly = counts.CHANGED + counts.REMOVED + counts.VALIDITY_ONLY === 0;
  const body = (
    <div className="ri-dt-w">
      <div className="ri-dt-hd">
        <nav className="ri-flt" aria-label="Show changes">
          {BUCKET_FILTERS.filter((b) => b.key === "ALL" || counts[b.key] > 0).map((b) => (
            <Link
              key={b.key}
              href={hrefFor({ bucket: b.key === "ALL" ? "all" : BUCKET_PARAM[b.key], offset: 0, all: false })}
              scroll={false}
              className={current === b.key ? "on" : ""}
              aria-current={current === b.key ? "true" : undefined}
            >
              {b.text} <span className="num">{b.key === "ALL" ? all : counts[b.key]}</span>
            </Link>
          ))}
        </nav>
        <span className="ri-lockn">
          <Icon name="lock" size={12} />
          Δ% and the source cell only — amounts are never shown
        </span>
      </div>
      <div className="ri-dt-s">
        <table className="ri-dt">
          <thead>
            <tr>
              <th scope="col">Change</th>
              <th scope="col">Carrier · lane</th>
              <th scope="col">Equip.</th>
              <th scope="col">Charge</th>
              <th scope="col" className="num">
                Δ%
              </th>
              <th scope="col">Cell</th>
              <th scope="col">Valid</th>
            </tr>
          </thead>
          <tbody>
            {diff.rows.map((r, i) => (
              <tr key={i}>
                <td>
                  <span className={`tg ${BUCKET[r.bucket].cls}`}>{BUCKET[r.bucket].text}</span>
                </td>
                <td className="ri-lane">
                  <span className="car">{r.carrier ?? "—"}</span>
                  <span className="mono">{laneText(r)}</span>
                </td>
                <td className="nowrap">{r.equipment ? equipmentLabel(r.equipment) : "—"}</td>
                <td className="mono">{r.charge ?? "—"}</td>
                <td className="num ri-pct">
                  {r.changes.length === 0 ? (
                    <span className="muted">{r.bucket === "ADDED" ? "new line" : r.bucket === "REMOVED" ? "dropped" : "—"}</span>
                  ) : (
                    r.changes.map((c, j) => (
                      <div key={j} className={c.direction === "up" ? "up" : c.direction === "down" ? "down" : c.kind === "amount" && c.delta_pct ? "" : "na"}>
                        {r.changes.length > 1 || (c.field && c.field !== "rate") ? <small>{c.field ?? "other"}</small> : null}
                        {formatDeltaPct(c)}
                      </div>
                    ))
                  )}
                </td>
                <td>
                  <CellRef cell={r.source_cell} withheld={r.source_withheld} />
                  {r.prev_cell ? <span className="ri-prev">was {r.prev_cell}</span> : null}
                </td>
                <td className="nowrap ri-val">
                  {r.bucket === "VALIDITY_ONLY" && r.old_valid ? <span className="was">{dateRange(r.old_valid.from, r.old_valid.to)}</span> : null}
                  {dateRange((r.new_valid ?? r.old_valid)?.from ?? null, (r.new_valid ?? r.old_valid)?.to ?? null)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {first ? (
        diff.rows_total > diff.rows.length ? (
          <Link className="ri-all" href={hrefFor({ offset: 0, all: true })} scroll={false}>
            Show all {diff.rows_total} rows
            <Icon name="down" size={13} />
          </Link>
        ) : null
      ) : (
        <nav className="ri-pager" aria-label="Diff pages">
          <span className="num">
            Rows {page.from}–{page.to} of {diff.rows_total}
          </span>
          {page.prev !== null ? (
            <Link href={hrefFor({ offset: page.prev, all: true })} scroll={false}>
              ← Previous
            </Link>
          ) : null}
          {page.next !== null ? (
            <Link href={hrefFor({ offset: page.next, all: true })} scroll={false}>
              Next →
            </Link>
          ) : null}
        </nav>
      )}
    </div>
  );
  if (!addedOnly) return body;
  return (
    <details className="ri-more-d" open={!first || current !== "ALL"}>
      <summary>
        <Icon name="down" size={14} />
        Every added charge ({counts.ADDED}) with its cell
      </summary>
      {body}
    </details>
  );
}

function SnapLine({ s, verb }: { s: SnapshotView; verb: string }) {
  return (
    <li>
      <span className="v">{verb}</span> <span className="mono">{s.tariff_id}</span> <span className="muted">{s.version}</span>
      <span className="d">
        {dateRange(s.valid_from, s.valid_to)} · activated {stampUtc(s.activated_at)}
        {s.activated_by_email ? ` by ${s.activated_by_email}` : ""}
      </span>
    </li>
  );
}

function Supersedes({ view }: { view: ImportView }) {
  const s = supersessionRows(view);
  const pending = ["draft", "blocked", "ready"].includes(view.status);
  const replaced = s.rows.flatMap((r) => (r.replaces ? [r.replaces] : []));
  if (replaced.length === 0 && s.retired.length === 0) {
    return pending ? <p className="ri-quiet">Supersedes nothing: no active snapshot holds these tariffs or this mapping yet.</p> : null;
  }
  return (
    <div className="ri-sup">
      <h5>{pending ? "Activating supersedes" : "Activation superseded"}</h5>
      <ul>
        {replaced.map((r) => (
          <SnapLine key={r.id} s={r} verb={pending ? "replaces" : "replaced"} />
        ))}
        {s.retired.map((r) => (
          <SnapLine key={r.id} s={r} verb={pending ? `retires from ${s.retiredFrom ?? "its start"}` : "retired"} />
        ))}
      </ul>
      {s.truncated ? <p className="ri-warn-p">More snapshots are involved than this page reads; activation supersedes every one of them.</p> : null}
    </div>
  );
}

function ActivationSummary({ view, canAct }: { view: ImportView; canAct: boolean }) {
  const t = view.tariffs ?? [];
  const lines = t.reduce((n, x) => n + x.lines, 0);
  const charges = t.reduce((n, x) => n + x.charges, 0);
  const modes = [...new Set(t.flatMap((x) => x.modes))].join("/");
  const from = t.map((x) => x.valid_from).sort()[0] ?? null;
  const to = t.some((x) => x.valid_to === null) ? null : (t.map((x) => x.valid_to!).sort().at(-1) ?? null);
  const s = supersessionRows(view);
  const sup = s.rows.filter((r) => r.replaces).length + s.retired.length;
  const written = view.supersedes.snapshots.filter((x) => x.role === "written");
  const done = view.activation !== null;
  return (
    <dl className="ri-kv">
      <dt>{done ? "Wrote snapshot" : "Becomes snapshot"}</dt>
      <dd>
        {done && written.length > 0 ? (
          written.length === 1 ? <span className="mono">{written[0]!.version}</span> : `${written.length} snapshots`
        ) : t.length === 1 ? (
          <span className="mono">{t[0]!.version}</span>
        ) : (
          `${plural(t.length, "snapshot")}`
        )}
      </dd>
      <dt>Lines</dt>
      <dd>
        {lines} {modes} lines · {plural(charges, "charge")}
      </dd>
      <dt>Valid</dt>
      <dd>{from ? dateRange(from, to) : "—"}</dd>
      <dt>Supersedes</dt>
      <dd>{sup === 0 ? "Nothing · a new tariff" : plural(sup, "snapshot")}</dd>
      <dt>{done ? "Import" : "Recorded with"}</dt>
      <dd>
        {done ? <span className="mono">{view.id.slice(0, 8)}</span> : canAct ? "your name · this report" : "the reviewer's name · this report"}
      </dd>
    </dl>
  );
}

export function ImportReview({
  view,
  role,
  query,
}: {
  view: ImportView;
  role: Role | null;
  /** The diff's bucket, page and lane cap the report was read with (rate_import_report). */
  query: DiffQuery;
}) {
  const mode = reviewMode(role, view.status);
  const canAct = mode === "act";
  const standing = importStanding(view);
  const steps = spineSteps(view);
  const t = view.tariffs ?? [];
  const from = t.map((x) => x.valid_from).sort()[0] ?? null;
  const to = t.some((x) => x.valid_to === null) ? null : (t.map((x) => x.valid_to!).sort().at(-1) ?? null);
  const modes = [...new Set(t.flatMap((x) => x.modes))];
  const pending = ["draft", "blocked", "ready"].includes(view.status);
  const order = [...view.warnings.map((g) => g.code), ...view.blocking.map((g) => g.code)];
  const groups = [...view.warnings.map((group) => ({ group, severity: "warn" as const })), ...view.blocking.map((group) => ({ group, severity: "block" as const }))];
  const otherBlocking = view.facts.blocking_codes.some((c) => c !== "INGEST_UFN");
  const hrefFor: DiffHref = (to) => {
    const bucket = to.bucket ?? query.bucket;
    const offset = to.offset ?? query.offset;
    const all = to.all ?? query.limit !== DIFF_FIRST_ROWS;
    const lanes = to.lanes ?? query.lanes;
    const qs = new URLSearchParams();
    if (bucket !== "all") qs.set("b", bucket);
    if (all) qs.set("rows", "all");
    if (offset > 0) qs.set("o", String(offset));
    if (lanes >= LANES_ALL) qs.set("lanes", "all");
    const q = qs.toString();
    return `/rates/${view.id}${q ? `?${q}` : ""}#diff`;
  };
  const sheets = [...new Set((view.reconciliation?.tables ?? []).map((x) => x.sheet))];
  const review = steps[3]!;

  return (
    <ReviewStateProvider facts={view.facts} canAct={canAct} order={order}>
      <div className="ri">
        <main className="ri-main" aria-labelledby="ri-title">
          <div className="rv-bar ri-bar">
            <nav className="crumb" aria-label="Breadcrumb">
              <Link href="/rates">Rates</Link>
              <Icon name="right" size={12} className="crumb-sep" />
              <Link href="/rates">Imports</Link>
              <Icon name="right" size={12} className="crumb-sep" />
              <b className="crumb-f">{view.file_name}</b>
            </nav>
            <span className="tg pl ri-map" title={`Saved mapping ${view.mapping_id}, version ${view.mapping_version}`}>
              <Icon name="doc" size={12} />
              Mapping v{view.mapping_version}
            </span>
          </div>
          <div className="ri-body">
            <header className="ri-hdr">
              <div className="ri-eb">
                <span className={`tg ${standing.tone}`}>{standing.text}</span>
                <span>
                  {modes.length > 0 ? `${modes.join(" / ")} rate sheet` : "Rate sheet"} · {plural(t.length, "tariff")}
                </span>
              </div>
              <h1 className="ri-title" id="ri-title">
                {view.file_name}
              </h1>
              <div className="ri-facts">
                <span>
                  Mapping <b>{view.mapping_id} v{view.mapping_version}</b>
                </span>
                {t.length === 1 ? (
                  <span>
                    Tariff <span className="mono">{t[0]!.id}</span>
                  </span>
                ) : null}
                {from ? (
                  <span>
                    Valid <b>{dateRange(from, to)}</b>
                  </span>
                ) : null}
                <span>
                  Uploaded <b>{stampUtc(view.created_at)}</b>
                  {view.created_by ? ` via ${view.created_by}` : ""}
                </span>
                {view.file_sha256 ? (
                  <span className="mono" title={`sha256 ${view.file_sha256}`}>
                    sha256 {view.file_sha256.slice(0, 12)}…
                  </span>
                ) : null}
              </div>
            </header>

            {view.rejection ? (
              <div className="ri-banner dng" role="note">
                <Icon name="x" size={15} />
                <p>
                  <b>Rejected</b> by {view.rejection.by ?? "a reviewer"} · {stampUtc(view.rejection.at)}
                  {view.rejection.reason ? <span className="q">&ldquo;{view.rejection.reason}&rdquo;</span> : null}
                </p>
              </div>
            ) : null}
            {view.status === "superseded" && view.superseded_at ? (
              <div className="ri-banner pl" role="note">
                <Icon name="layers" size={15} />
                <p>
                  <b>Superseded</b> {stampUtc(view.superseded_at)} — a newer import replaced every one of its snapshots. Receipts still name them.
                </p>
              </div>
            ) : null}

            <ol className="ri-spine">
              <li className={`ri-sp ${steps[0]!.state}`}>
                <StepIx step={steps[0]!} n={1} />
                <div>
                  <div className="ri-sh">
                    <h3>Read</h3>
                    <small>
                      {steps[0]!.state === "fail"
                        ? "the file could not be read through the saved mapping"
                        : `${plural(sheets.length, "sheet")}${sheets.length ? `, ${sheets.join(", ")}` : ""} · the saved mapping read ${plural(view.reconciliation?.tables.length ?? 0, "table")}`}
                    </small>
                  </div>
                </div>
              </li>
              <li className={`ri-sp ${steps[1]!.state}`}>
                <StepIx step={steps[1]!} n={2} />
                <div>
                  <div className="ri-sh">
                    <h3>Reconciled</h3>
                    <small>every source row mapped, skipped or rejected</small>
                    {view.reconciliation ? <small className={`r${view.reconciliation.balanced ? "" : " bad"}`}>{view.reconciliation.balanced ? "balanced" : "does not add up"}</small> : null}
                  </div>
                  {steps[1]!.state !== "wait" ? <Reconciled view={view} /> : null}
                </div>
              </li>
              <li className={`ri-sp ${steps[2]!.state}`} id="diff">
                <StepIx step={steps[2]!} n={3} />
                <div>
                  <div className="ri-sh">
                    <h3>{pending ? "Diffed against the active snapshot" : "Diff as reviewed"}</h3>
                    <small>{view.diff ? diffSummary(view.diff.counts) : "the stored diff could not be read — re-run the import"}</small>
                  </div>
                  {view.diff ? (
                    <>
                      <div className="ri-cnts">
                        {(["ADDED", "CHANGED", "REMOVED", "VALIDITY_ONLY"] as const).map((b) => {
                          const n = (view.diff!.row_counts ?? view.diff!.counts)[b];
                          const onlyAdded = (view.diff!.row_counts ?? view.diff!.counts).CHANGED + (view.diff!.row_counts ?? view.diff!.counts).REMOVED === 0;
                          return (
                            <span key={b} className={`ri-cn${n > 0 ? ` on ${b.toLowerCase()}` : ""}`}>
                              <b className="num">{n}</b>
                              {b === "ADDED" ? (n > 0 && onlyAdded ? "charges added" : "added") : b === "VALIDITY_ONLY" ? "validity only" : b.toLowerCase()}
                            </span>
                          );
                        })}
                        <span className="ri-cn">
                          <b className="num">{view.diff.counts.UNCHANGED}</b>unchanged
                        </span>
                      </div>
                      <Coverage view={view} hrefFor={hrefFor} lanes={query.lanes} />
                      <DiffRows view={view} query={query} hrefFor={hrefFor} />
                      <Supersedes view={view} />
                    </>
                  ) : null}
                </div>
              </li>
              <li className={`ri-sp ${review.state}`}>
                <StepIx step={review} n={4} />
                <div>
                  <div className="ri-sh">
                    <h3>{review.label}</h3>
                    <small>
                      {view.status === "blocked"
                        ? `${plural(view.blocking.length, "blocking issue")} · fix the sheet or the mapping and re-run the import${view.facts.blocking_codes.every((c) => c === "INGEST_UFN") ? ", or give the end date" : ""}`
                        : view.warnings.length > 0
                          ? view.activation
                            ? `${plural(view.activation.acknowledged.length, "warning")} acknowledged · each names its cell`
                            : `${plural(view.warnings.length, "warning")} · each names its cell${canAct ? " · acknowledge every one to activate" : ""}`
                          : view.activation
                            ? "no warnings to acknowledge"
                            : pending
                              ? "no warnings — nothing to acknowledge"
                              : "—"}
                    </small>
                  </div>
                  {view.blocking.length > 0 ? <BlockingRows blocking={view.blocking} resolvedUfn={view.activation?.reviewer_valid_to ?? null} /> : null}
                  {view.warnings.length > 0 ? (
                    <WarningRows warnings={view.warnings} actedBy={view.activation ? { by: view.activation.by, acknowledged: view.activation.acknowledged } : undefined} />
                  ) : null}
                  {!view.facts.issues_readable ? <p className="ri-warn-p">The stored issue list could not be read, so this import cannot be activated here — re-run the import.</p> : null}
                </div>
              </li>
            </ol>
          </div>
        </main>

        <aside className="ri-insp" aria-label="Cell and activation">
          {groups.length > 0 || pending ? <CellCard groups={groups} /> : null}
          <section className="card ri-ac" aria-labelledby="ri-ac-h">
            <div className="ri-ch">
              <h2 id="ri-ac-h">{view.activation ? "Activation record" : view.rejection ? "Rejection record" : "Activation"}</h2>
              {mode === "act" ? <AckCount /> : null}
            </div>
            {view.rejection ? (
              <dl className="ri-kv">
                <dt>Rejected by</dt>
                <dd>{view.rejection.by ?? "a reviewer"}</dd>
                <dt>When</dt>
                <dd>{stampUtc(view.rejection.at)}</dd>
                <dt>Reason</dt>
                <dd className="wrap">{view.rejection.reason ?? "—"}</dd>
              </dl>
            ) : (
              <ActivationSummary view={view} canAct={canAct} />
            )}
            {view.activation ? (
              <dl className="ri-kv ri-kv2">
                <dt>Activated by</dt>
                <dd>{view.activation.by ?? "a reviewer"}</dd>
                <dt>When</dt>
                <dd>{stampUtc(view.activation.at)}</dd>
                <dt>Acknowledged</dt>
                <dd>{view.activation.acknowledged.length === 0 ? "nothing to acknowledge" : view.activation.acknowledged.map(issueLabel).join("; ")}</dd>
                {view.activation.reviewer_valid_to ? (
                  <>
                    <dt>End date (yours)</dt>
                    <dd>{view.activation.reviewer_valid_to}</dd>
                  </>
                ) : null}
              </dl>
            ) : null}
            {mode === "act" ? (
              <>
                <EndDateField />
                <ActivateControls importId={view.id} note={supersessionNote(view.mapping_id)} otherBlocking={otherBlocking} />
              </>
            ) : mode === "read-only" ? (
              <p className="readonly ri-ro">
                <Icon name="lock" size={14} />
                {view.status === "draft"
                  ? "Draft — this import is still being prepared and cannot be activated yet."
                  : "Read-only — your role can read this import; activating or rejecting it needs the reviewer or owner role."}
              </p>
            ) : view.status === "activated" ? (
              <p className="dock-info ok ri-ro">
                <Icon name="check" size={14} />
                Active: the pricing worker reads these snapshots for quotes within their validity.
              </p>
            ) : null}
          </section>
        </aside>
        {mode === "act" ? <PhoneActivateBar /> : null}
      </div>
    </ReviewStateProvider>
  );
}
