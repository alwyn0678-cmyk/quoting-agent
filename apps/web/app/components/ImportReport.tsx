import Link from "next/link";
import type { DiffRowView, ImportView, SnapshotView, Supersession } from "../../src/lib/rates";
import { diffSummary } from "../../src/lib/rates";
import { issueLabel, utc, validity } from "../../src/lib/format";
import { rejectImportAction } from "../actions";
import { ActivatePanel } from "./ActivatePanel";
import { IssueBody, RateChip } from "./RateParts";
import { SubmitButton } from "./SubmitButton";

/** Diff rows rendered (largest |Δ%| first); the counts always cover every row. */
const DIFF_ROWS_SHOWN = 300;
const PENDING = new Set(["draft", "blocked", "ready"]);

const signed = (d: string) => (d.startsWith("-") || /^0+(\.0+)?$/.test(d) ? d : `+${d}`);
/** Δ % to two places for a steady column — padding only (the producer already rounds to 2 dp). */
const pct2 = (p: string) => {
  const [int, frac = ""] = p.split(".");
  return frac.length >= 2 ? p : `${int}.${frac.padEnd(2, "0")}`;
};

const BUCKET: Record<DiffRowView["bucket"], { cls: string; text: string }> = {
  CHANGED: { cls: "esc", text: "Changed" },
  ADDED: { cls: "sent", text: "Added" },
  REMOVED: { cls: "err", text: "Removed" },
  VALIDITY_ONLY: { cls: "recv", text: "Validity" },
};

function SnapshotCell({ s, verb }: { s: SnapshotView | null; verb: string }) {
  if (!s) return <span className="muted">—</span>;
  return (
    <div className="snapcell">
      <div>
        {verb} <b>{s.version}</b> <RateChip chip={s.chip} />
      </div>
      <div className="muted">
        {validity(s.valid_from, s.valid_to)}
        {s.superseded_from ? ` · superseded from ${s.superseded_from}` : ""}
      </div>
      <div className="muted">
        activated by {s.activated_by_email ?? "(unknown reviewer)"} · {utc(s.activated_at)}
      </div>
    </div>
  );
}

function Tariffs({ view, related }: { view: ImportView; related: Supersession }) {
  if (view.tariffs === null) {
    return <div className="escalation"><strong>Tariffs unreadable.</strong> The stored tariffs could not be read — re-run the import.</div>;
  }
  const { rows, retired } = related;
  if (rows.length === 0) return <div className="muted">This import carries no tariffs.</div>;
  const pending = PENDING.has(view.status);
  return (
    <>
      <div className="tablewrap">
        <table className="rt">
          <thead>
            <tr>
              <th>Tariff</th>
              <th>Version</th>
              <th>Modes</th>
              <th>Valid</th>
              <th className="num">Lines</th>
              <th>{pending ? "Would supersede" : "Superseded"} — same tariff id</th>
              {pending ? null : <th>Snapshot written</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.head.id}>
                <td className="mono nowrap">{r.head.id}</td>
                <td className="nowrap">{r.head.version}</td>
                <td>{r.head.modes.join(", ")}</td>
                <td className="nowrap">{validity(r.head.valid_from, r.head.valid_to)}</td>
                <td className="num">{r.head.lines}</td>
                <td>{r.replaces ? <SnapshotCell s={r.replaces} verb="" /> : <span className="muted">{pending ? "nothing — a new tariff" : "—"}</span>}</td>
                {pending ? null : <td><SnapshotCell s={r.snapshot} verb="" /></td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {retired.length > 0 ? (
        <>
          <div className="sectlabel">
            {pending ? "Would also retire" : "Also retired"} — {retired.length} snapshot{retired.length === 1 ? "" : "s"} of mapping {view.mapping_id}{" "}
            whose tariff this sheet no longer has{pending && related.retiredFrom ? `, from ${related.retiredFrom}` : ""}
          </div>
          <div className="tablewrap">
            <table className="rt">
              <thead>
                <tr>
                  <th>Tariff</th>
                  <th>Modes</th>
                  <th>{pending ? "Would retire" : "Retired"}</th>
                </tr>
              </thead>
              <tbody>
                {retired.map((s) => (
                  <tr key={s.id}>
                    <td className="mono nowrap">{s.tariff_id}</td>
                    <td>{s.modes.join(", ")}</td>
                    <td><SnapshotCell s={s} verb="" /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
      {related.truncated ? (
        <div className="escalation">
          <strong>List incomplete.</strong> More snapshots are involved than this page reads; activation supersedes every one of them.
        </div>
      ) : null}
    </>
  );
}

function DiffTable({ view }: { view: ImportView }) {
  const diff = view.diff;
  if (!diff) {
    return (
      <div className="escalation">
        <strong>Diff unreadable.</strong> The stored diff is not in the report format, so there is nothing to review and this
        import cannot be activated here — re-run the import.
      </div>
    );
  }
  const shown = diff.rows.slice(0, DIFF_ROWS_SHOWN);
  return (
    <>
      <div className="diffcounts">
        {(["CHANGED", "ADDED", "REMOVED", "VALIDITY_ONLY"] as const).map((b) => (
          <span key={b} className={`chip ${BUCKET[b].cls}`}>
            {diff.counts[b]} {BUCKET[b].text}
          </span>
        ))}
        <span className="chip arch">{diff.counts.UNCHANGED} Unchanged</span>
      </div>
      {shown.length === 0 ? (
        <div className="muted">No line changes against the active snapshot.</div>
      ) : (
        <div className="tablewrap">
          <table className="rt diff">
            <thead>
              <tr>
                <th>Change</th>
                <th title="mode · carrier · origin · destination · equipment · charge · price kind">Line</th>
                <th>Old</th>
                <th>New</th>
                <th className="num">Δ</th>
                <th className="num">Δ %</th>
                <th>Source</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r, i) => (
                <tr key={`${r.key_text}-${i}`}>
                  <td>
                    <span className={`chip ${BUCKET[r.bucket].cls}`}>{BUCKET[r.bucket].text}</span>
                  </td>
                  <td className="keytext">{r.key_text}</td>
                  <td className="nowrap">
                    {r.old ? (
                      <>
                        <div>{r.old.amount}</div>
                        <div className="muted">{validity(r.old.valid_from, r.old.valid_to)}</div>
                      </>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td className="nowrap">
                    {r.new ? (
                      <>
                        <div>{r.new.amount}</div>
                        <div className="muted">{validity(r.new.valid_from, r.new.valid_to)}</div>
                      </>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td className="num">
                    {r.changes.length === 0 ? <span className="muted">—</span> : null}
                    {r.changes.map((c, j) => (
                      <div key={j}>
                        {r.changes.length > 1 || c.field !== "rate" ? <span className="muted">{c.field}: </span> : null}
                        {c.delta !== null ? signed(c.delta) : `${c.old ?? "—"} → ${c.new ?? "—"}`}
                      </div>
                    ))}
                  </td>
                  <td className="num">
                    {r.changes.map((c, j) => (
                      <div key={j}>{c.delta_pct !== null ? `${signed(pct2(c.delta_pct))} %` : <span className="muted">—</span>}</div>
                    ))}
                    {r.changes.length === 0 ? <span className="muted">—</span> : null}
                  </td>
                  <td>
                    <code className="cell">{(r.new ?? r.old)?.source ?? "—"}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {diff.rows.length > shown.length ? (
        <p className="costnote">
          Showing the {shown.length} largest movements of {diff.rows.length} changed lines; the counts above cover every line.
        </p>
      ) : null}

      {diff.coverage.length > 0 ? (
        <>
          <div className="sectlabel">Lane coverage — before and after</div>
          <div className="tablewrap">
            <table className="rt">
              <thead>
                <tr>
                  <th>Mode</th>
                  <th>Carrier</th>
                  <th>Lane</th>
                  <th>Before</th>
                  <th>After</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {diff.coverage.map((c, i) => (
                  <tr key={i} className={c.status === "dropped" ? "dropped" : ""}>
                    <td>{c.mode}</td>
                    <td>{c.carrier}</td>
                    <td className="nowrap">
                      {c.origin} → {c.destination}
                    </td>
                    <td>{c.before.length ? c.before.join(", ") : <span className="muted">—</span>}</td>
                    <td>{c.after.length ? c.after.join(", ") : <span className="muted">—</span>}</td>
                    <td>
                      <span className={`chip ${c.status === "dropped" ? "err" : c.status === "added" ? "sent" : c.status === "changed" ? "esc" : "arch"}`}>
                        {c.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </>
  );
}

function Reconciliation({ view }: { view: ImportView }) {
  const r = view.reconciliation;
  if (!r) return <div className="muted">The stored reconciliation could not be read.</div>;
  const stats: [string, number | null][] = [
    ["source rows", r.source_rows],
    ["mapped", r.mapped],
    ["skipped", r.skipped],
    ["rejected", r.rejected],
    ["rate lines", r.lines],
  ];
  return (
    <>
      <div className="totals">
        {stats.map(([label, n]) => (
          <div className="stat" key={label}>
            <div className="statn">{n ?? "—"}</div>
            <div className="statl">{label}</div>
          </div>
        ))}
      </div>
      {r.balanced ? null : (
        <div className="escalation">
          <strong>Rows don&apos;t add up.</strong> Mapped + skipped + rejected is not the number of source rows — re-run the import.
        </div>
      )}
      {r.tables.length > 0 ? (
        <div className="tablewrap">
          <table className="rt">
            <thead>
              <tr>
                <th>Sheet · table</th>
                <th className="num">Rows</th>
                <th className="num">Mapped</th>
                <th className="num">Skipped</th>
                <th className="num">Rejected</th>
                <th className="num">Lines</th>
                <th>Why skipped / rejected</th>
              </tr>
            </thead>
            <tbody>
              {r.tables.map((t, i) => (
                <tr key={i}>
                  <td>
                    {t.sheet} · {t.table}
                    {t.balanced ? null : <span className="chip err">unbalanced</span>}
                  </td>
                  <td className="num">{t.data_rows}</td>
                  <td className="num">{t.mapped}</td>
                  <td className="num">{t.skipped}</td>
                  <td className="num">{t.rejected}</td>
                  <td className="num">{t.lines}</td>
                  <td>
                    {[...t.skipped_by_reason.map(([k, n]) => `${k} ×${n}`), ...t.rejected_by_code.map(([k, n]) => `${issueLabel(k)} ×${n}`)].join(" · ") || (
                      <span className="muted">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </>
  );
}

/** The reviewer's report of one rate import (P2a C3): what blocks it, what it changes, and the act. */
/** `canReview`: the signed-in user's role may activate or reject (reviewer or owner, migration 0040). A viewer sees
 *  the report without the review panel — and the RPCs refuse a viewer anyway (QA403). */
export function ImportReport({ view, related, canReview }: { view: ImportView; related: Supersession; canReview: boolean }) {
  const pending = PENDING.has(view.status);
  const otherBlocking = view.facts.blocking_codes.some((c) => c !== "INGEST_UFN");
  return (
    <div className="ratewrap">
      <Link href="/rates" className="back">
        ← All imports
      </Link>
      <h2 className="dsubj filename">{view.file_name}</h2>
      <div className="dhdr">
        <RateChip chip={view.chip} />
        <span>
          mapping <b>{view.mapping_id}</b> v{view.mapping_version}
        </span>
        <span>
          · uploaded {utc(view.created_at)} by {view.created_by}
        </span>
        <span className="mono" title={view.file_sha256}>
          · sha256 {view.file_sha256.slice(0, 12)}…
        </span>
      </div>
      <div className="dhdr">Diff: {diffSummary(view.diff?.counts ?? null)}</div>

      {view.activation ? (
        <div className={`sentinfo ${view.status === "superseded" ? "sim" : "real"}`}>
          <span className="ic" aria-hidden>
            ✓
          </span>
          <div>
            Activated by <b>{view.activation.by ?? "(unknown reviewer)"}</b> · {utc(view.activation.at)}
            {view.activation.acknowledged.length > 0 ? ` · acknowledged: ${view.activation.acknowledged.map(issueLabel).join("; ")}` : ""}
            {view.activation.reviewer_valid_to ? ` · reviewer's end date ${view.activation.reviewer_valid_to}` : ""}
            {view.status === "superseded" && view.superseded_at
              ? ` — superseded ${utc(view.superseded_at)}: a newer import replaced every one of its snapshots.`
              : ""}
          </div>
        </div>
      ) : null}
      {view.rejection ? (
        <div className="escalation">
          <strong>Rejected</strong> by {view.rejection.by ?? "(unknown reviewer)"} · {utc(view.rejection.at)}
          {view.rejection.reason ? <div className="reason">&ldquo;{view.rejection.reason}&rdquo;</div> : null}
        </div>
      ) : null}
      {view.status === "draft" ? (
        <div className="sentinfo sim">
          <span className="ic" aria-hidden>
            ⏳
          </span>
          <div>Draft — this import is still being prepared and cannot be activated yet.</div>
        </div>
      ) : null}

      {!view.facts.issues_readable ? (
        <div className="escalation">
          <strong>Issues unreadable.</strong> The stored issue list could not be read, so this import cannot be activated here —
          re-run the import.
        </div>
      ) : null}

      {view.blocking.length > 0 ? (
        <>
          <div className="sectlabel">Blocking issues ({view.blocking.length})</div>
          <div className="issues">
            {view.blocking.map((g) => (
              <div className="issue block" key={g.code}>
                <IssueBody group={g} />
                {g.code === "INGEST_UFN" && view.activation?.reviewer_valid_to ? (
                  <div className="resolved">Resolved by the reviewer&apos;s end date {view.activation.reviewer_valid_to}.</div>
                ) : null}
              </div>
            ))}
          </div>
        </>
      ) : null}

      {!pending && view.warnings.length > 0 ? (
        <>
          <div className="sectlabel">Warnings ({view.warnings.length})</div>
          <div className="issues">
            {view.warnings.map((g) => (
              <div className="issue warn acked" key={g.code}>
                <IssueBody group={g} />
              </div>
            ))}
          </div>
        </>
      ) : null}

      <div className="sectlabel">Reconciliation — every source row mapped, skipped or rejected</div>
      <Reconciliation view={view} />

      <div className="sectlabel">Tariffs in this import</div>
      <Tariffs view={view} related={related} />

      <div className="sectlabel">
        {pending ? "Diff against the active snapshot" : "Diff as reviewed — against the snapshot active when the import was made"} — sorted by |Δ %|
      </div>
      <DiffTable view={view} />

      {pending && !canReview ? (
        <div className="readonlynote">Read-only — your viewer role can read this import but not activate or reject it. A reviewer or the owner does.</div>
      ) : null}
      {pending && canReview ? (
        <div className="reviewbox">
          <div className="sectlabel">Your review</div>
          <ActivatePanel facts={view.facts} warnings={view.warnings} mappingId={view.mapping_id} />
          <details className="rejectbox" open={otherBlocking}>
            <summary>Reject this import…</summary>
            <form action={rejectImportAction}>
              <input type="hidden" name="importId" value={view.id} />
              <label htmlFor="reason">Reason (recorded with your name; 1–1000 characters)</label>
              <textarea id="reason" name="reason" required maxLength={1000} rows={3} placeholder="e.g. wrong carrier sheet — the Q1 file was uploaded twice" />
              <SubmitButton className="btn warn">✕ Reject import</SubmitButton>
            </form>
          </details>
        </div>
      ) : null}
    </div>
  );
}
