import type { RequestView } from "../../../src/lib/dashboard";
import { reasonLabel } from "../../../src/lib/format";
import { stamp } from "../../../src/lib/fields";
import { APPROVE_FORM_ID } from "../../../src/lib/review";
import { approveAction } from "../../actions";
import { Icon } from "../Icon";
import { SubmitButton } from "../SubmitButton";

/** Approve only what the reviewer can see will be sent: a readable quote, a draft and a recipient, bound to this
 *  exact view by its fingerprint (approve_request refuses it if anything changed since the render). */
export function approvable(r: RequestView, canReview: boolean): boolean {
  return canReview && r.status === "awaiting_review" && !!r.quote && r.quote.version !== "unreadable" && !!r.draft && !!r.send_to && !!r.approval_fingerprint;
}

/**
 * The send dock: exactly what will be sent — the recipient the send worker uses (public.send_to, never the
 * sender-controlled display name), the subject, and the body as the worker sends it (coalesce(edited_body, body)),
 * rendered as text — and the one approve form. The button, the phone's sticky bar and the A key all submit this
 * form: one server action, one fingerprint.
 */
export function SendDock({ r, canReview }: { r: RequestView; canReview: boolean }) {
  const d = r.draft;
  const can = approvable(r, canReview);

  if (r.status === "escalated" || r.status === "error") {
    return (
      <section className="dock dock-sm card" aria-labelledby="dock-h">
        <header className="dock-hd">
          <Icon name="alert" size={15} />
          <h2 id="dock-h">No reply will be sent</h2>
        </header>
        <div className="dock-body">
          <p>
            {r.status === "error" ? (
              <>The run stopped with an error before a reply was drafted.</>
            ) : (
              <>
                Escalated{r.escalation_reason ? <> — <b>{reasonLabel(r.escalation_reason)}</b></> : null}.
              </>
            )}{" "}
            A person takes it from here: reply yourself, or re-run it once the cause is fixed.
          </p>
          {r.missing_fields.length > 0 ? (
            <p className="muted">
              Missing: <b>{r.missing_fields.join(", ")}</b>
            </p>
          ) : null}
        </div>
      </section>
    );
  }

  if (!d) {
    return (
      <section className="dock dock-sm card" aria-labelledby="dock-h">
        <header className="dock-hd">
          <Icon name="clock" size={15} />
          <h2 id="dock-h">No reply yet</h2>
        </header>
        <div className="dock-body">
          <p className="muted">{r.status === "received" || r.status === "processing" ? "The agent is still working on this request." : "No reply was drafted for this request."}</p>
        </div>
      </section>
    );
  }

  const byCode = r.quote?.version === 2 && d.send_body === d.body;
  return (
    <section className="dock card" aria-labelledby="dock-h">
      <header className="dock-hd">
        <Icon name="send" size={15} />
        <h2 id="dock-h">{r.status === "sent" ? "What was sent" : "What will be sent"}</h2>
      </header>
      <dl className="env">
        <dt>To</dt>
        <dd>{r.send_to ?? <span className="dng-text">No valid address</span>}</dd>
        <dt>Subject</dt>
        <dd className="wrap">{d.subject}</dd>
      </dl>
      <div className="ltr" tabIndex={0} aria-label="Reply body, exactly as it will be sent">
        {d.send_body}
      </div>
      {byCode ? (
        <p className="ok2">
          <Icon name="check" size={12} />
          Written by code from the phrasebook — the model chose only the language and tone
        </p>
      ) : null}

      {r.status === "awaiting_review" && !r.send_to ? (
        <p className="dock-warn">
          <b>No valid recipient address</b> in “{r.from_email ?? "(unknown sender)"}” — this reply cannot be sent. Reply manually or re-run the request.
        </p>
      ) : null}

      {can ? (
        <div className="go">
          <form id={APPROVE_FORM_ID} action={approveAction}>
            <input type="hidden" name="requestId" value={r.id} />
            <input type="hidden" name="fingerprint" value={r.approval_fingerprint!} />
            <SubmitButton className="primary approve">
              <Icon name="send" size={16} />
              Approve and send
              <kbd aria-hidden>A</kbd>
            </SubmitButton>
          </form>
          <p className="cap">
            Sends 1 email to <b>{r.send_to}</b>. Bound to this draft: any change voids the approval.
          </p>
          {/* Phones: the same form's submit button, pinned to the bottom of the screen. */}
          <div className="mbar">
            <button type="submit" form={APPROVE_FORM_ID} className="primary">
              <Icon name="send" size={16} />
              Approve and send
            </button>
            <p className="cap">
              To <b>{r.send_to}</b> · bound to this draft
            </p>
          </div>
        </div>
      ) : null}

      {!canReview && r.status === "awaiting_review" ? (
        <p className="readonly">
          <Icon name="lock" size={12} /> Read-only — your viewer role can read this quote but not approve it. A reviewer or the owner approves.
        </p>
      ) : null}

      {r.status === "sending" ? (
        <p className="dock-info">
          <Icon name="clock" size={13} /> Approved — the reply is <b>queued for send</b>
          {r.send_to ? ` to ${r.send_to}` : ""}. The send worker dispatches it and marks it sent.
        </p>
      ) : null}
      {r.status === "sent" ? (
        d.sent_at ? (
          <p className="dock-info ok">
            <Icon name="check" size={13} /> Sent to <b>{r.send_to ?? "the requester"}</b> · {stamp(d.sent_at)}
          </p>
        ) : (
          <p className="dock-info">
            <Icon name="check" size={13} /> Approved{d.simulated_sent_at ? ` · ${stamp(d.simulated_sent_at)}` : ""} — recorded as a <b>simulated</b> send (no email was dispatched).
          </p>
        )
      ) : null}
    </section>
  );
}
