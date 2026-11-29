"use client";

import { useEffect } from "react";
import { useFormStatus } from "react-dom";
import { activateButton } from "../../../src/lib/rate-keys";
import { endDateNote, type IssueGroup } from "../../../src/lib/rates";
import { cellNeighbourhood, issueMeaning, issueTag } from "../../../src/lib/rate-display";
import { activateImportAction, rejectImportAction } from "../../actions";
import { Icon } from "../Icon";
import { CellRef } from "../RateParts";
import { SubmitButton } from "../SubmitButton";
import { ACTIVATE_FORM_ID, useReviewState } from "./ReviewState";

/** Cells listed per issue before "+N more" — an import can raise one issue per bad cell. */
const CELLS_SHOWN = 6;

function Cells({ group }: { group: IssueGroup }) {
  const shown = group.items.slice(0, CELLS_SHOWN);
  const more = group.items.length - shown.length;
  return (
    <span className="ri-cells">
      {shown.map((i, n) => (
        <CellRef key={n} cell={i.cell} withheld={i.withheld} />
      ))}
      {more > 0 ? <span className="ri-more">+{more}</span> : null}
    </span>
  );
}

/**
 * Step 4 for a pending import with warnings: one row per warning code (what activate_rate_import requires acknowledged),
 * each with its cells. A reviewer ticks it (a real checkbox: Space toggles, Tab moves); a viewer sees the same rows with
 * no control. Focusing or clicking a row shows its cell in the inspector; Enter on it moves focus there.
 */
export function WarningRows({ warnings, actedBy }: { warnings: IssueGroup[]; actedBy?: { by: string | null; acknowledged: string[] } }) {
  const { canAct, acked, toggle, sel, select } = useReviewState();
  return (
    <div className="ri-wrs">
      {warnings.map((g) => {
        const on = actedBy ? actedBy.acknowledged.includes(g.code) : acked.includes(g.code);
        const id = `ack-${g.code}`;
        return (
          <div
            key={g.code}
            className={`ri-wr${on ? " on" : ""}${sel === g.code ? " cur" : ""}`}
            data-issue={g.code}
            onClick={() => select(g.code)}
          >
            {canAct && !actedBy ? (
              <input
                id={id}
                type="checkbox"
                className="ri-ck"
                checked={on}
                onChange={(e) => toggle(g.code, e.target.checked)}
                onFocus={() => select(g.code)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) {
                    e.preventDefault();
                    select(g.code);
                    document.getElementById("ri-cell-h")?.focus();
                  }
                }}
                aria-describedby={`${id}-d`}
              />
            ) : (
              <span className={`ri-ck static${on ? " on" : ""}`} aria-hidden>
                {on ? <Icon name="check" size={12} /> : null}
              </span>
            )}
            <div className="ri-wr-t">
              <h4>{canAct && !actedBy ? <label htmlFor={id}>{g.label}</label> : g.label}</h4>
              <p id={`${id}-d`}>
                {issueMeaning(g.code)}
                {g.items.length > 1 ? ` ${g.items.length} occurrences.` : ""}
              </p>
              {on ? (
                <span className="ri-by">{actedBy ? `Acknowledged by ${actedBy.by ?? "the reviewer"}` : "Acknowledged by you"}</span>
              ) : canAct && !actedBy && sel === g.code ? (
                <span className="ri-kb">
                  <kbd>Space</kbd> acknowledge · <kbd>↵</kbd> open the cell
                </span>
              ) : !canAct && !actedBy ? (
                <span className="ri-kb">Not acknowledged — a reviewer or the owner acknowledges it</span>
              ) : null}
            </div>
            <Cells group={g} />
          </div>
        );
      })}
    </div>
  );
}

/** A blocking issue: what it means and every cell it names (no control — fixing the sheet or the mapping resolves it). */
export function BlockingRows({ blocking, resolvedUfn }: { blocking: IssueGroup[]; resolvedUfn: string | null }) {
  const { sel, select } = useReviewState();
  return (
    <div className="ri-wrs">
      {blocking.map((g) => (
        <div key={g.code} className={`ri-wr bl${sel === g.code ? " cur" : ""}`} data-issue={g.code} tabIndex={0} onClick={() => select(g.code)} onFocus={() => select(g.code)}>
          <span className="ri-ck static bl" aria-hidden>
            <Icon name="x" size={12} />
          </span>
          <div className="ri-wr-t">
            <h4>{g.label}</h4>
            <p>
              {issueMeaning(g.code)}
              {g.items.length > 1 ? ` ${g.items.length} occurrences.` : ""}
            </p>
            {g.code === "INGEST_UFN" && resolvedUfn ? <span className="ri-by">Resolved by the reviewer&apos;s end date {resolvedUfn}.</span> : null}
          </div>
          <Cells group={g} />
        </div>
      ))}
    </div>
  );
}

const MASKED_HEAD = new Set(["INGEST_HIDDEN_COLUMN_IGNORED", "INGEST_UNMAPPED_COLUMN"]);
const ROW_CODES = new Set(["INGEST_NOTE_WITH_AMOUNT", "INGEST_NOTE_IGNORED", "INGEST_HIDDEN_ROW_IGNORED", "INGEST_DUPLICATE_IN_FILE", "INGEST_EXPIRED_ROWS"]);

/** The inspector's cell card: where the selected issue sits in the sheet (positions only — every value masked). */
export function CellCard({ groups }: { groups: { group: IssueGroup; severity: "warn" | "block" }[] }) {
  const { sel, canAct, acked, toggle, facts } = useReviewState();
  const found = groups.find((g) => g.group.code === sel) ?? groups[0];
  if (!found) {
    return (
      <section className="card ri-cell" aria-labelledby="ri-cell-h">
        <div className="ri-ch">
          <Icon name="check" size={15} className="ok" />
          <h2 id="ri-cell-h" tabIndex={-1}>
            No warnings
          </h2>
        </div>
        <p className="ri-xp">Every source row was mapped, or skipped or rejected with a named reason. Nothing needs acknowledging.</p>
        <p className="ri-xn">
          <Icon name="lock" size={12} />
          Amounts masked · the dashboard never shows buy rates
        </p>
      </section>
    );
  }
  const { group, severity } = found;
  const first = group.items.find((i) => i.cell) ?? null;
  const at = cellNeighbourhood(first?.cell ?? null);
  const pending = facts.status === "ready" || facts.status === "blocked";
  const on = acked.includes(group.code);
  const colMode = MASKED_HEAD.has(group.code);
  const rowMode = ROW_CODES.has(group.code);
  const hit = (c: string, r: number) => (colMode ? c === at?.col : rowMode ? r === at?.row : c === at?.col && r === at?.row);
  return (
    <section className={`card ri-cell${severity === "block" ? " bl" : ""}`} aria-labelledby="ri-cell-h">
      <div className="ri-ch">
        <Icon name={colMode ? "eyeoff" : severity === "block" ? "alert" : "sheet"} size={15} />
        <h2 id="ri-cell-h" tabIndex={-1}>
          {first?.cell ? `Cell ${first.cell}` : group.label}
        </h2>
        <span className={`tg ${severity === "block" ? "dng" : "wrn"} r`}>{issueTag(group.code, severity)}</span>
      </div>
      {at ? (
        <div className="ri-xl" role="img" aria-label={`Sheet ${at.sheet}, ${colMode ? `column ${at.col}` : rowMode ? `row ${at.row}` : `cell ${at.col}${at.row}`}; values masked`}>
          <div className="ri-xr cl">
            <span className="rn" />
            {at.cols.map((c) => (
              <span key={c} className={colMode && c === at.col ? "hid" : !colMode && !rowMode && c === at.col ? "tgt" : ""}>
                {c}
              </span>
            ))}
          </div>
          {at.rows.map((r) => (
            <div key={r} className={`ri-xr${rowMode && r === at.row ? " rowhit" : ""}`}>
              <span className="rn">{r}</span>
              {at.cols.map((c) => (
                <span key={c} className={hit(c, r) ? (colMode ? "hid" : "tgt") : ""}>
                  <i className="mask" />
                </span>
              ))}
            </div>
          ))}
        </div>
      ) : null}
      <p className="ri-xn">
        <Icon name="lock" size={12} />
        {first?.cell || !group.items.some((i) => i.withheld) ? "Amounts masked · the dashboard never shows buy rates" : "Cell withheld: its sheet's name may state an amount"}
      </p>
      <p className="ri-xp">{issueMeaning(group.code)}</p>
      {group.items.length > 1 ? (
        <p className="ri-xp sub">
          Also at{" "}
          {group.items
            .filter((i) => i !== first)
            .slice(0, 8)
            .map((i, n) => (
              <span key={n}>
                {n > 0 ? " · " : ""}
                <CellRef cell={i.cell} withheld={i.withheld} />
              </span>
            ))}
          {group.items.length > 9 ? ` and ${group.items.length - 9} more` : ""}
        </p>
      ) : null}
      {severity === "warn" && pending && canAct ? (
        <div className="ri-xa">
          <button type="button" className={`ri-ackbtn${on ? " on" : ""}`} onClick={() => toggle(group.code)} aria-pressed={on}>
            <Icon name="check" size={14} />
            {on ? "Acknowledged" : "Acknowledge this warning"}
          </button>
        </div>
      ) : null}
    </section>
  );
}

/** The end date for an open-ended ("until further notice") validity, when INGEST_UFN is the import's one blocker. */
export function EndDateField() {
  const { state, validTo, setValidTo, facts, canAct } = useReviewState();
  const ufnOnly = state.needs_end_date && facts.blocking_codes.every((c) => c === "INGEST_UFN");
  if (!canAct || !ufnOnly || !state.end_date_bounds) return null;
  return (
    <div className="ri-end">
      <label htmlFor="valid_to">End date for the “until further notice” validity</label>
      <input id="valid_to" type="date" required min={state.end_date_bounds.min} max={state.end_date_bounds.max} value={validTo} onChange={(e) => setValidTo(e.target.value)} />
      <span className="hint">{endDateNote(state.end_date_bounds)}</span>
    </div>
  );
}

/** The activate form's submit button: reports the submission to the review (the phone bar and ⌘↵ read it) and is
 *  disabled while it runs. */
function ActivateSubmit() {
  const { state, setPending } = useReviewState();
  const { pending } = useFormStatus();
  useEffect(() => setPending(pending), [pending, setPending]);
  const b = activateButton(state.allowed, pending);
  return (
    <button type="submit" className={`ri-activate${b.disabled && !b.busy ? " off" : ""}`} disabled={b.disabled} aria-busy={b.busy || undefined}>
      <Icon name={state.allowed ? "check" : "lock"} size={15} />
      {b.label}
      <kbd aria-hidden>⌘↵</kbd>
    </button>
  );
}

/** Activate (the reviewer's act) and Reject — enabled only when the shared activation rule allows it. */
export function ActivateControls({ importId, note, otherBlocking }: { importId: string; note: string; otherBlocking: boolean }) {
  const { state, acked, validTo, facts } = useReviewState();
  const onlyAcks = state.reasons.length > 0 && state.reasons.every((r) => r.startsWith("Acknowledge each warning"));
  return (
    <div className="ri-go">
      <form id={ACTIVATE_FORM_ID} action={activateImportAction}>
        <input type="hidden" name="importId" value={importId} />
        {acked.filter((c) => facts.warning_codes.includes(c)).map((c) => (
          <input key={c} type="hidden" name="ack" value={c} />
        ))}
        {validTo ? <input type="hidden" name="valid_to" value={validTo} /> : null}
        <ActivateSubmit />
      </form>
      <div className="ri-capt" aria-live="polite">
        {state.allowed ? (
          <>{note}</>
        ) : onlyAcks ? (
          <>
            <b>
              {state.left} warning{state.left === 1 ? "" : "s"} left.
            </b>{" "}
            What you reviewed is exactly what goes live.
          </>
        ) : (
          <ul>
            {state.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        )}
      </div>
      <details className="ri-rj" open={otherBlocking}>
        <summary>
          <span>Wrong file or mapping?</span>
          <b>Reject import</b>
        </summary>
        <form id="reject-form" action={rejectImportAction}>
          <input type="hidden" name="importId" value={importId} />
          <label htmlFor="reason">Reason — recorded with your name (1–1000 characters)</label>
          <textarea id="reason" name="reason" required maxLength={1000} rows={3} placeholder="e.g. wrong carrier sheet — the Q1 file was uploaded twice" />
          <SubmitButton className="btn warn small">
            <Icon name="x" size={13} />
            Reject import
          </SubmitButton>
        </form>
      </details>
    </div>
  );
}

/** Phones: the activation card sits under the report, so a sticky bar keeps Activate (the same form) in reach. */
export function PhoneActivateBar() {
  const { state, pending } = useReviewState();
  const b = activateButton(state.allowed, pending);
  return (
    <div className="ri-mbar" role="region" aria-label="Activation">
      <span className="ri-mbar-t">
        {state.allowed ? "Every warning acknowledged" : state.left > 0 ? `${state.left} warning${state.left === 1 ? "" : "s"} left` : "Not activatable yet"}
      </span>
      <button type="submit" form={ACTIVATE_FORM_ID} className={`ri-activate sm${b.disabled && !b.busy ? " off" : ""}`} disabled={b.disabled} aria-busy={b.busy || undefined}>
        <Icon name={state.allowed ? "check" : "lock"} size={14} />
        {b.busy ? "Activating…" : "Activate"}
      </button>
    </div>
  );
}

/** "1 of 2 acknowledged" in the activation card's header. */
export function AckCount() {
  const { facts, acked } = useReviewState();
  const n = facts.warning_codes.length;
  if (n === 0) return null;
  const done = facts.warning_codes.filter((c) => acked.includes(c)).length;
  return (
    <span className="r ri-sub" aria-live="polite">
      {done} of {n} acknowledged
    </span>
  );
}
