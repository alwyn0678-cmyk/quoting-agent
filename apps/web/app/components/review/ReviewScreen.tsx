import Link from "next/link";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "../../../lib/supabase/server";
import { brushFields, extractionFields } from "../../../src/lib/brush";
import { customerHref, customerKeyFromSendTo } from "../../../src/lib/customers";
import {
  getRequestForTenant, listRequestsForTenant, navCountsForTenant, pageIndex, pageSummary, param, tabCountsForTenant,
  type ListOptions, type QuoteV2View, type RequestView,
} from "../../../src/lib/dashboard";
import { dayMonthYear, extractionView, splitMoney, stamp } from "../../../src/lib/fields";
import { reasonLabel } from "../../../src/lib/format";
import { readProvenance, snapshotSummary, type Provenance } from "../../../src/lib/provenance";
import { approvable, filterCounts, laneCodes, optionTags, parseFilter, reviewHref, senderName } from "../../../src/lib/review";
import { canReview, readRole } from "../../../src/lib/roles";
import { CONFIDENCE_THRESHOLD, runTimeline } from "../../../src/lib/timeline";
import { archiveAction, requeueAction, unarchiveAction } from "../../actions";
import { AppShell } from "../AppShell";
import { Icon } from "../Icon";
import { StatusBadge } from "../StatusBadge";
import { SubmitButton } from "../SubmitButton";
import { Evidence } from "./Evidence";
import { QuoteTable } from "./QuoteTable";
import { ReceiptDrawer } from "./ReceiptDrawer";
import { DetailBar, ReviewList } from "./ReviewList";
import { ReviewProvider } from "./ReviewProvider";
import { RunTimeline } from "./RunTimeline";
import { SendDock } from "./SendDock";
import type { OptionView, ReceiptLineView, RowView } from "./types";

export type ReviewTab = "inbox" | "quotes" | "archive";

const TABS: Record<ReviewTab, { base: string; title: string; opts: ListOptions; noun: string; empty: string }> = {
  inbox: { base: "/inbox", title: "Inbox", opts: {}, noun: "active", empty: "No requests yet. New quote requests appear here as they arrive." },
  quotes: { base: "/quotes", title: "Quotations", opts: { quotedOnly: true }, noun: "quoted", empty: "No quotations yet. A request appears here once the agent has priced it." },
  archive: { base: "/archive", title: "Archive", opts: { archived: true }, noun: "archived", empty: "Nothing archived. Sent and escalated requests can be archived from their detail." },
};

type Params = { sel?: string | string[]; page?: string | string[]; after?: string | string[]; before?: string | string[]; f?: string | string[] };

function rowOf(r: RequestView, href: string): RowView {
  const q = r.quote;
  const v2 = q?.version === 2 ? q : null;
  const lane = v2 ? laneCodes(v2.options[0]!.route) : q?.version === 1 ? q.lane : "";
  const meta = v2 ? [v2.options[0]!.mode, v2.option_count > 1 ? `${v2.option_count} options` : null].filter(Boolean).join(" · ") : "";
  return {
    id: r.id,
    href,
    status: r.status,
    flag: r.injection_flag,
    archived: r.archived_at !== null,
    sender: senderName(r.from_email),
    subject: r.subject ?? "(no subject)",
    amount: q?.total ?? null,
    lane,
    laneCoded: !!v2 && lane !== v2.options[0]!.route,
    meta,
    reason: r.status === "escalated" && r.escalation_reason ? reasonLabel(r.escalation_reason) : r.status === "error" ? "Run error" : null,
    search: [r.from_email, r.subject, v2?.options[0]?.route, v2?.options.map((o) => o.carrier_label).join(" ")].filter(Boolean).join(" "),
  };
}

function optionsOf(q: QuoteV2View, snapshots: Record<string, string>, shared: string | null): OptionView[] {
  const tags = optionTags(q.options);
  return q.options.map((o, i) => {
    const m = splitMoney(o.total);
    return {
      option_id: o.option_id,
      n: i + 1,
      carrier: o.carrier_label ?? `Option ${i + 1}`,
      transit: o.transit_days === null ? "—" : `${o.transit_days} ${o.transit_days === 1 ? "day" : "days"}`,
      validUntil: dayMonthYear(o.valid_until),
      total: o.total,
      currency: m.currency,
      amount: m.amount,
      tags: tags[i]!,
      included: o.lines.length > 0 ? o.lines.map((l) => l.label) : o.included,
      // the email's own lines under the option (a forward rate's "Rates apply to cargo ready from …", rated weight)
      notes: o.notes,
      // its tariff snapshot, when the options were not all priced from one
      snapshot: shared === null ? (snapshots[o.option_id] ?? null) : null,
    };
  });
}

/** The receipt chips per option: the rate-backed lines request_provenance returned (code + tariff description). */
function receiptLines(p: Provenance | null): Record<string, ReceiptLineView[]> | null {
  if (!p) return null;
  return Object.fromEntries(p.options.map((o) => [o.option_id, o.lines.map((l) => ({ code: l.code, description: l.description }))]));
}

/**
 * The one review screen behind Inbox, Quotations and Archive: the list on the left (filters with exact counts,
 * groups, search), the selected request in the middle (status, the 7-step run timeline from recorded facts, the
 * injection banner, the fenced email linked verbatim to the fields, the quotation) and on the right the receipt
 * drawer and the send dock — exactly what will be sent, bound to this draft. Viewers see all of it read-only.
 */
export async function ReviewScreen({ tab, searchParams }: { tab: ReviewTab; searchParams: Promise<Params> }) {
  const t = TABS[tab];
  const params = await searchParams;
  const selectedId = param(params.sel) ?? null;
  const filter = parseFilter(params.f);
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const at = { after: param(params.after), before: param(params.before) };
  const [page, counts, tabCounts, role, selected, provenance] = await Promise.all([
    listRequestsForTenant(supabase, { ...t.opts, filter, page: pageIndex(params.page), ...at }),
    navCountsForTenant(supabase),
    tabCountsForTenant(supabase, t.opts),
    readRole(supabase),
    selectedId ? getRequestForTenant(supabase, selectedId, { ...t.opts, detail: true }) : Promise.resolve(null),
    selectedId ? readProvenance(supabase, selectedId) : Promise.resolve(null),
  ]);
  const reviewer = canReview(role);
  const position = { f: filter, after: at.after, before: at.before, page: page.page };
  const rows = page.views.map((r) => rowOf(r, reviewHref(t.base, { sel: r.id, ...position })));
  const filters = filterCounts(tabCounts).map((f) => ({ ...f, href: reviewHref(t.base, { f: f.key }), on: f.key === filter }));
  const listHref = reviewHref(t.base, position);
  const older = page.older ? reviewHref(t.base, { f: filter, after: page.older, page: page.page + 1 }) : null;
  const newer = page.newer ? reviewHref(t.base, { f: filter, before: page.newer, page: Math.max(0, page.page - 1) }) : null;
  const summary = `${pageSummary(page, t.noun === "active" ? "active request" : `${t.noun} request`)}${tab !== "archive" ? ` · ${tabCounts.awaiting} awaiting` : ""}`;

  const r = selected;
  // the sender's customer page, keyed from the database's own parse of the sender (send_to — what 0044's sender_spelling
  // is), never from a JavaScript re-parse: a header with a U+FEFF would otherwise link to a customer that does not exist
  const senderKey = r ? await customerKeyFromSendTo(r.send_to) : null;
  const q2 = r?.quote?.version === 2 ? r.quote : null;
  const snaps = snapshotSummary(provenance);
  const options = q2 ? optionsOf(q2, snaps.perOption, snaps.shared) : [];
  const steps = r
    ? runTimeline({
        status: r.status,
        escalation_reason: r.escalation_reason,
        missing_fields: r.missing_fields,
        confidence: extractionView(r.extraction)?.confidence ?? null,
        hasExtraction: extractionView(r.extraction) !== null,
        hasQuote: r.quote !== null,
        hasDraft: r.draft !== null,
        run: provenance?.run ?? null,
      })
    : [];
  const guardPassed = steps.find((s) => s.key === "guard")?.state === "done";
  const hasReceipts = !!provenance && provenance.options.some((o) => o.lines.length > 0);
  const view = r ? extractionView(r.extraction) : null;
  const body = r?.body ?? "";
  const brushes = view ? brushFields(body, extractionFields(r!.extraction)) : [];
  const fxNote = q2 ? [...new Map(q2.options.flatMap((o) => o.fx_notes).map((n) => [`${n.from}${n.to}${n.source}${n.as_of}`, n])).values()] : [];
  const canAct = r && reviewer;
  const terminal = r && (r.status === "escalated" || r.status === "error");
  // Re-run / Archive / Restore, role-gated (the RPCs refuse a viewer anyway): in the bar on wide screens, below the
  // request on phones (the phone bar has no room for them).
  const actions = r ? (
    <>
                  {canAct && terminal && !r.archived_at ? (
                    <form action={requeueAction}>
                      <input type="hidden" name="requestId" value={r.id} />
                      <SubmitButton className="btn">
                        <Icon name="refresh" size={14} />
                        Re-run
                      </SubmitButton>
                    </form>
                  ) : null}
                  {canAct && !r.archived_at && (terminal || r.status === "sent") ? (
                    <form action={archiveAction}>
                      <input type="hidden" name="requestId" value={r.id} />
                      <SubmitButton className="btn">
                        <Icon name="box" size={14} />
                        Archive
                      </SubmitButton>
                    </form>
                  ) : null}
                  {canAct && r.archived_at ? (
                    <form action={unarchiveAction}>
                      <input type="hidden" name="requestId" value={r.id} />
                      <SubmitButton className="btn">
                        <Icon name="restore" size={14} />
                        Restore
                      </SubmitButton>
                    </form>
                  ) : null}
                  {canAct && r.archived_at && terminal ? (
                    <form action={requeueAction}>
                      <input type="hidden" name="requestId" value={r.id} />
                      <SubmitButton className="btn">
                        <Icon name="refresh" size={14} />
                        Re-run
                      </SubmitButton>
                    </form>
                  ) : null}
    </>
  ) : null;
  const hasActions = !!canAct && (!!terminal || r?.status === "sent" || !!r?.archived_at);

  return (
    <AppShell active={tab} userEmail={user.email ?? ""} role={role} title={t.title} counts={counts} variant="review" detail={!!r}>
      <ReviewProvider rows={rows} order={rows.map((x) => x.id)} selectedId={r?.id ?? selectedId} canApprove={!!r && approvable(r, reviewer)} hasReceipts={hasReceipts}>
        <div className={`rv${r ? " has-sel" : ""}`}>
          <ReviewList title={t.title} summary={summary} filters={filters} older={older} newer={newer} emptyText={filter === "all" ? t.empty : "Nothing matches this filter."} />

          {r ? (
            <>
              <main className="rv-main" aria-labelledby="rv-title">
                <DetailBar tabLabel={t.title} listHref={listHref}>
                  {actions}
                </DetailBar>

                <div className="rv-body">
                  <div className="rv-chips">
                    <StatusBadge status={r.status} long />
                    {r.injection_flag ? (
                      <span className="tg dng">
                        <Icon name="shield" size={12} />
                        Injection flagged
                      </span>
                    ) : null}
                    {r.archived_at ? <span className="tg pl">Archived · {stamp(r.archived_at)}</span> : null}
                  </div>
                  <h2 className="rv-title" id="rv-title">
                    {r.subject ?? "(no subject)"}
                  </h2>
                  <p className="rv-meta">
                    From <b>{r.from_email ?? "(unknown sender)"}</b>
                    {senderKey ? (
                      <>
                        {" "}
                        <Link href={customerHref(senderKey)} className="rv-cust" title="This sender's customer page: every request and quote">
                          <Icon name="users" size={12} />
                          Customer
                        </Link>
                      </>
                    ) : null}{" "}
                    · {stamp(r.created_at)}
                    {provenance?.model_calls ? ` · ${provenance.model_calls} model call${provenance.model_calls === 1 ? "" : "s"}` : ""}
                  </p>

                  <RunTimeline steps={steps} awaiting={r.status === "awaiting_review"} />

                  {r.injection_flag ? (
                    <div className="alert" role="note" aria-labelledby="alert-h">
                      <span className="alert-ic" aria-hidden>
                        <Icon name="shield" size={18} />
                      </span>
                      <div>
                        <h3 id="alert-h">
                          Prompt injection flagged and <em>contained</em>
                        </h3>
                        <p>
                          The model flagged text in this email that tries to instruct it. It was read only as data: every price came from code
                          {guardPassed && provenance?.run ? `, and the guard re-derived all ${provenance.run.lines_checked} lines independently` : ""}.
                          {r.quote ? "" : " No reply was drafted."}
                        </p>
                      </div>
                      {q2 ? (
                        <div className="cmp">
                          <span>priced by code</span>
                          <b className="money total num">{q2.total}</b>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {terminal ? (
                    <div className="esc-note" role="note">
                      <Icon name="alert" size={16} />
                      <p>
                        <b>{r.status === "error" ? "The run stopped with an error" : `Escalated — ${r.escalation_reason ? reasonLabel(r.escalation_reason) : "needs a person"}`}.</b>{" "}
                        {r.missing_fields.length > 0 ? `Missing: ${r.missing_fields.join(", ")}. ` : ""}
                        No reply can be sent automatically.
                      </p>
                    </div>
                  ) : null}

                  <Evidence body={body} rows={view?.rows ?? []} brushes={brushes} notStated={view?.notStated ?? []} confidence={view?.confidence ?? null} threshold={CONFIDENCE_THRESHOLD} />

                  {q2 ? (
                    <section className="qt" aria-labelledby="qt-h">
                      <div className="lab">
                        <b id="qt-h">Quotation</b>
                        <span className="lab-t">
                          {q2.option_count} option{q2.option_count === 1 ? "" : "s"}
                          {q2.cargo ? ` · ${q2.cargo}` : ""} · valid until {dayMonthYear(q2.validity ?? "")} · priced by code
                          {snaps.shared ? (
                            <>
                              {" "}
                              from snapshot <span className="code">{snaps.shared}</span>
                            </>
                          ) : null}
                        </span>
                      </div>
                      <QuoteTable options={options} receipts={receiptLines(provenance)} />
                      <p className="qn">
                        {fxNote.map((n) => (
                          <span key={`${n.from}${n.to}${n.as_of}`}>
                            {n.from} → {n.to} at {n.source} of <b>{dayMonthYear(n.as_of)}</b>
                          </span>
                        ))}
                        <span>Totals only · buy rates and margin never leave the server</span>
                      </p>
                      {q2.assumptions.length > 0 ? (
                        <ul className="qassume" aria-label="Assumptions the quote rests on">
                          {q2.assumptions.map((a) => (
                            <li key={a}>{a}</li>
                          ))}
                        </ul>
                      ) : null}
                    </section>
                  ) : r.quote?.version === 1 ? (
                    <section className="qt">
                      <div className="lab">
                        <b>Quotation</b>
                        <span className="lab-t">{r.quote.headline} · card {r.quote.rate_card_version}</span>
                      </div>
                      <p className="qn">
                        All-in <b className="money total num">{r.quote.total}</b> · valid through {dayMonthYear(r.quote.validity_through)}
                      </p>
                    </section>
                  ) : r.quote?.version === "unreadable" ? (
                    <div className="esc-note" role="note">
                      <Icon name="alert" size={16} />
                      <p>
                        <b>{r.quote.headline}.</b> The stored quote snapshot could not be read, so this reply cannot be approved here — re-run the request or price it manually.
                      </p>
                    </div>
                  ) : null}

                  {hasActions ? (
                    <div className="rv-actions-m" role="group" aria-label="Actions on this request">
                      {actions}
                    </div>
                  ) : null}
                </div>
              </main>
              <aside className="rv-insp" aria-label="Receipt and reply">
                <ReceiptDrawer provenance={provenance} options={options} guardPassed={guardPassed} />
                <SendDock r={r} canReview={reviewer} />
              </aside>
            </>
          ) : (
            <main className="rv-main rv-empty" aria-label="No request selected">
              <div className="rv-empty-in">
                <Icon name="inbox" size={28} />
                <p>{rows.length > 0 ? "Select a request to review it." : t.empty}</p>
                {rows.length > 0 ? (
                  <p className="muted small">
                    <kbd>J</kbd> <kbd>K</kbd> move through the list · <kbd>/</kbd> search
                  </p>
                ) : null}
                {selectedId ? <p className="muted small">That request is not in {t.title.toLowerCase()} — it may have moved or belong to another company.</p> : null}
              </div>
            </main>
          )}
        </div>
      </ReviewProvider>
    </AppShell>
  );
}
