import Link from "next/link";
import { customerHref, customersHref, historyHref, LIST_PAGE, sinceLabel, type CustomerList, type CustomerPage, type CustomerSummary } from "../../../src/lib/customers";
import { stamp } from "../../../src/lib/fields";
import { minorMoney, reasonLabel } from "../../../src/lib/format";
import { initials } from "../../../src/lib/nav";
import { modeLabel } from "../../../src/lib/overview";
import { LANGUAGE_LABEL } from "../../../src/lib/settings";
import { Icon } from "../Icon";
import { StatusBadge } from "../StatusBadge";

/**
 * The customers list and a customer's page (dashboard Stage 4). Every figure is customer_list / customer_detail's
 * (migration 0044 — the caller's company, any role, allowlisted: a quote's customer-facing total at most, never a buy
 * amount, margin or cost). Every sender-written string — display names, addresses as written, subjects, the places a
 * customer typed — is rendered as text, never as HTML.
 */

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** Quoted · escalated · other as a thin bar in the Overview's marks, with the words beside it (never colour alone). */
export function Outcome({ c }: { c: Pick<CustomerSummary, "requests" | "quoted" | "escalated" | "other"> }) {
  const parts = [
    { n: c.quoted, cls: "mk-q", label: "quoted" },
    { n: c.escalated, cls: "mk-e", label: "escalated" },
    { n: c.other, cls: "mk-o", label: "other" },
  ].filter((p) => p.n > 0);
  return (
    <span className="cu-out">
      <span className="cu-bar" aria-hidden>
        {parts.map((p) => (
          <i key={p.cls} className={`sb-p ${p.cls}`} style={{ flexGrow: p.n / Math.max(1, c.requests) }} />
        ))}
      </span>
      <span className="cu-out-t">{parts.length === 0 ? "—" : parts.map((p) => `${p.n} ${p.label}`).join(" · ")}</span>
    </span>
  );
}

function Lanes({ lanes }: { lanes: CustomerSummary["lanes"] }) {
  if (lanes.length === 0) return <span className="muted">Not recorded</span>;
  return (
    <span className="cu-chips">
      {lanes.map((l) => (
        <span key={l.lane} className="cu-lane" title={`${plural(l.n, "request")} on ${l.lane}`}>
          {l.lane}
          {l.n > 1 ? <small className="num">×{l.n}</small> : null}
        </span>
      ))}
    </span>
  );
}

// ── the list ────────────────────────────────────────────────────────────────────────────────────────────────────
export function CustomersTable({ list, now }: { list: CustomerList; now: Date }) {
  const page = Math.floor(list.offset / LIST_PAGE);
  const from = list.offset + 1;
  const to = list.offset + list.items.length;
  return (
    <>
      <div className="cu-tw">
        <table className="cu-t">
          <caption className="sr-only">Customers, the most recent contact first</caption>
          <thead>
            <tr>
              <th scope="col">Customer</th>
              <th scope="col">Last contact</th>
              <th scope="col" className="num">
                Requests
              </th>
              <th scope="col">Outcome</th>
              <th scope="col">Lanes requested</th>
              <th scope="col">Modes</th>
              <th scope="col">Replied in</th>
            </tr>
          </thead>
          <tbody>
            {list.items.map((c) => (
              <tr key={c.key}>
                <td className="cu-who">
                  <Link href={customerHref(c.key)} className="cu-link">
                    <span className="cu-av" aria-hidden>
                      {initials(c.name ?? c.address)}
                    </span>
                    <span className="cu-id">
                      <b>{c.name ?? c.address}</b>
                      <small>{c.name ? c.address : c.domain}</small>
                    </span>
                  </Link>
                  {c.awaiting > 0 ? <span className="tg acc cu-await">{c.awaiting} awaiting review</span> : null}
                </td>
                <td data-label="Last contact" className="nowrap">
                  <time dateTime={c.last_at} title={stamp(c.last_at)}>
                    {sinceLabel(c.last_at, now)}
                  </time>
                </td>
                <td data-label="Requests" className="num cu-n">
                  {c.requests.toLocaleString("en-US")}
                </td>
                <td data-label="Outcome">
                  <Outcome c={c} />
                </td>
                <td data-label="Lanes requested">
                  <Lanes lanes={c.lanes} />
                </td>
                <td data-label="Modes">{c.modes.length === 0 ? <span className="muted">Not recorded</span> : c.modes.map((m) => modeLabel(m.mode)).join(", ")}</td>
                <td data-label="Replied in">{c.languages.length === 0 ? <span className="muted">No reply drafted</span> : c.languages.map((l) => LANGUAGE_LABEL[l.language]).join(", ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {list.total > LIST_PAGE ? (
        <nav className="cu-pager" aria-label="Pages">
          {page > 0 ? (
            <Link href={customersHref(page - 1)} className="btn">
              <Icon name="left" size={14} />
              Previous
            </Link>
          ) : (
            <span />
          )}
          <span className="num">
            {from.toLocaleString("en-US")}–{to.toLocaleString("en-US")} of {list.total.toLocaleString("en-US")}
          </span>
          {to < list.total ? (
            <Link href={customersHref(page + 1)} className="btn">
              Next
              <Icon name="right" size={14} />
            </Link>
          ) : (
            <span />
          )}
        </nav>
      ) : null}
    </>
  );
}

/** How customers are counted, in the reviewer's words (the rule is 0044's; ASSUMPTIONS Q18). */
export function HowCounted({ unreadable }: { unreadable: number }) {
  return (
    <details className="cu-how">
      <summary>
        <Icon name="down" size={13} />
        How customers are counted
      </summary>
      <ul>
        <li>
          <b>One customer per email address</b> — the address a reply goes to. Capital letters do not matter
          (<span className="mono">Jane.Doe@Acme.example</span> is <span className="mono">jane.doe@acme.example</span>); the name shown is the
          latest one the sender used.
        </li>
        <li>
          <b>Never merged:</b> a plus-address (<span className="mono">jane+quotes@</span>) is its own customer, shown on the page as possibly the same
          mailbox; addresses that differ in any other way are different customers.
        </li>
        <li>
          <b>Derived from stored requests only.</b> Lanes and modes are what each request asked for; the language is the one each reply was
          drafted in. Totals are what was quoted to the customer — never a buy rate or a margin.
        </li>
        {unreadable > 0 ? (
          <li>
            {plural(unreadable, "request")} came from a header with no readable email address and {unreadable === 1 ? "is" : "are"} not listed
            here — the inbox and ⌘K search still find {unreadable === 1 ? "it" : "them"}.
          </li>
        ) : null}
      </ul>
    </details>
  );
}

// ── a customer's page ───────────────────────────────────────────────────────────────────────────────────────────
function Ranked({ title, rows, empty }: { title: string; rows: { label: string; n: number }[]; empty: string }) {
  const top = Math.max(1, ...rows.map((r) => r.n));
  return (
    <section className="ovc cu-card" aria-label={title}>
      <h2 className="cu-h">{title}</h2>
      {rows.length === 0 ? (
        <p className="cu-empty">{empty}</p>
      ) : (
        <ul className="bl">
          {rows.map((r) => (
            <li key={r.label}>
              <span className="nm" title={r.label}>
                {r.label}
              </span>
              <span className="n num">{r.n.toLocaleString("en-US")}</span>
              <span className="tr" aria-hidden>
                <span className="fl mk-m" style={{ width: `${(r.n / top) * 100}%` }} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function CustomerOverview({ page, now }: { page: CustomerPage; now: Date }) {
  const c = page.customer;
  const decided = c.quoted + c.escalated;
  return (
    <>
      <ul className="cu-kpis">
        <li className="kt">
          <span className="kt-l">Requests</span>
          <span className="kt-v num">{c.requests.toLocaleString("en-US")}</span>
          <span className="kt-c">
            since <time dateTime={c.first_at}>{stamp(c.first_at).replace(/, .*$/, "")}</time>
          </span>
        </li>
        <li className="kt">
          <span className="kt-l">Quoted</span>
          <span className="kt-v num">{c.quoted.toLocaleString("en-US")}</span>
          <span className="kt-c">{decided > 0 ? `${Math.round((c.quoted / decided) * 100)}% of decided requests` : "none decided yet"}</span>
        </li>
        <li className="kt">
          <span className="kt-l">Escalated</span>
          <span className="kt-v num">{c.escalated.toLocaleString("en-US")}</span>
          <span className="kt-c">{c.other > 0 ? `${c.other} in progress or a run error` : "needed a person"}</span>
        </li>
        <li className="kt">
          <span className="kt-l">Awaiting review</span>
          <span className="kt-v num">{c.awaiting.toLocaleString("en-US")}</span>
          <span className="kt-c">
            last contact <time dateTime={c.last_at} title={stamp(c.last_at)}>{sinceLabel(c.last_at, now)}</time>
          </span>
        </li>
      </ul>
      <div className="cu-grid">
        <Ranked title="Lanes requested" rows={c.lanes.map((l) => ({ label: l.lane, n: l.n }))} empty="No lane recorded — the requests' extractions name none." />
        <Ranked title="Modes requested" rows={c.modes.map((m) => ({ label: modeLabel(m.mode), n: m.n }))} empty="No mode recorded." />
        <Ranked title="Replies drafted in" rows={c.languages.map((l) => ({ label: LANGUAGE_LABEL[l.language], n: l.n }))} empty="No reply has been drafted for this customer yet." />
        <section className="ovc cu-card cu-who-card" aria-label="Who this is">
          <h2 className="cu-h">How they write</h2>
          <dl className="cu-dl">
            <div>
              <dt>Names used</dt>
              <dd>{c.names.length === 0 ? <span className="muted">No display name — the address alone</span> : c.names.join(" · ")}</dd>
            </div>
            <div>
              <dt>Address as written</dt>
              <dd>
                <ul className="cu-spell">
                  {c.spellings.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              </dd>
            </div>
            {page.related.length > 0 ? (
              <div>
                <dt>Possibly the same mailbox</dt>
                <dd>
                  <ul className="cu-rel">
                    {page.related.map((r) => (
                      <li key={r.key}>
                        <Link href={customerHref(r.key)} className="mono">
                          {r.address}
                        </Link>
                        <small>
                          {plural(r.requests, "request")} · kept as its own customer
                        </small>
                      </li>
                    ))}
                  </ul>
                </dd>
              </div>
            ) : null}
          </dl>
        </section>
      </div>
    </>
  );
}

export function History({ page, now }: { page: CustomerPage; now: Date }) {
  const h = page.history;
  const p = Math.floor(h.offset / Math.max(1, h.limit));
  const key = page.customer.key;
  return (
    <section className="ovc cu-hist" aria-labelledby="cu-hist-h">
      <div className="ovc-h">
        <div>
          <h2 id="cu-hist-h" className="cu-h">
            History
          </h2>
          <p className="ovc-s">
            <b>{h.total.toLocaleString("en-US")}</b> request{h.total === 1 ? "" : "s"}, newest first · each opens on the review screen
          </p>
        </div>
      </div>
      <ol className="cu-hl">
        {h.items.map((i) => {
          const total = i.quote ? minorMoney(i.quote.total_minor, i.quote.currency) : null;
          return (
            <li key={i.id}>
              <Link href={historyHref(i)} className="cu-hr">
                <span className="cu-hd">
                  <time dateTime={i.received_at} title={stamp(i.received_at)}>
                    {sinceLabel(i.received_at, now)}
                  </time>
                </span>
                <span className="cu-hm">
                  <span className="cu-hs">{i.subject ?? <span className="muted">(no subject)</span>}</span>
                  <span className="cu-hx">
                    {[i.lane, i.mode ? modeLabel(i.mode) : null, i.language ? `replied in ${LANGUAGE_LABEL[i.language]}` : null].filter(Boolean).join(" · ") || "No lane recorded"}
                  </span>
                </span>
                <span className="cu-ht">
                  {total ? (
                    <b className="num cu-total" title={`Quoted to the customer · ${i.quote!.options} option${i.quote!.options === 1 ? "" : "s"}`}>
                      {total}
                    </b>
                  ) : i.status === "escalated" && i.reason ? (
                    <span className="tg wrn">{reasonLabel(i.reason)}</span>
                  ) : null}
                  <span className="cu-tags">
                    {i.flagged ? (
                      <span className="tg dng">
                        <Icon name="shield" size={12} />
                        Injection
                      </span>
                    ) : null}
                    {i.archived ? <span className="tg pl">Archived</span> : null}
                    <StatusBadge status={i.status} />
                  </span>
                </span>
                <Icon name="right" size={14} className="cu-chev" />
              </Link>
            </li>
          );
        })}
      </ol>
      {h.total > h.limit ? (
        <nav className="cu-pager" aria-label="History pages">
          {p > 0 ? (
            <Link href={customerHref(key, p - 1)} className="btn">
              <Icon name="left" size={14} />
              Newer
            </Link>
          ) : (
            <span />
          )}
          <span className="num">
            {(h.offset + 1).toLocaleString("en-US")}–{(h.offset + h.items.length).toLocaleString("en-US")} of {h.total.toLocaleString("en-US")}
          </span>
          {h.offset + h.items.length < h.total ? (
            <Link href={customerHref(key, p + 1)} className="btn">
              Older
              <Icon name="right" size={14} />
            </Link>
          ) : (
            <span />
          )}
        </nav>
      ) : null}
    </section>
  );
}

export function CustomersState({ kind, retry }: { kind: "error" | "missing"; retry: string }) {
  return (
    <div className={`state${kind === "error" ? " err" : ""}`} role={kind === "error" ? "alert" : undefined}>
      <span className="state-ic" aria-hidden>
        <Icon name={kind === "error" ? "alert" : "users"} size={20} />
      </span>
      <h2 className="state-title">{kind === "error" ? "The customers could not be read" : "No such customer here"}</h2>
      <p>
        {kind === "error"
          ? "Their records did not come back from the database. Nothing is shown rather than something wrong; every other page works."
          : "No request in your company's records came from this customer. The link may be wrong, or it may belong to another company."}
      </p>
      <div className="state-acts">
        <Link href="/customers" className="btn primary">
          All customers
        </Link>
        {kind === "error" ? (
          <a href={retry} className="btn">
            <Icon name="refresh" size={14} />
            Try again
          </a>
        ) : null}
      </div>
    </div>
  );
}
