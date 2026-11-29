import Link from "next/link";
import type { ReactNode } from "react";
import { createSupabaseServerClient } from "../../../lib/supabase/server";
import { stamp } from "../../../src/lib/fields";
import {
  ageText, capScale, dayLabel, delta, deltaText, emptyCopy, escalationLabel, formatCount, formatShare, formatUsd, formatUsdTick, kpiTiles, modeLabel, niceTicks,
  periodHref, readOverview, type KpiTile, type Overview, type Period,
} from "../../../src/lib/overview";
import { Icon, type IconName } from "../Icon";
import { ColumnChart, type ChartColumn } from "./ColumnChart";

/**
 * The Overview's figures, read once per period through overview_kpis (migration 0043 — aggregates only, the caller's
 * tenant, any role) and rendered on the server. Every number on the page is the database's figure or a deterministic
 * format of it (src/lib/overview.ts); nothing here aggregates rows. A failed or untrusted read shows an error state —
 * never zeros.
 */
export async function OverviewBody({ period, reviewer }: { period: Period; reviewer: boolean }) {
  const supabase = await createSupabaseServerClient();
  let o: Overview;
  try {
    o = await readOverview(supabase, period);
  } catch (e) {
    console.error("overview: overview_kpis could not be read", e);
    return <OverviewError period={period} />;
  }
  return (
    <>
      <KpiRow tiles={kpiTiles(o)} days={o.period.days} />
      <div className="ov-grid">
        <RequestsCard o={o} />
        <AwaitingCard o={o} reviewer={reviewer} />
        <OutcomeCard o={o} />
        <ReasonsCard o={o} />
        <ModesCard o={o} />
        <SpendCard o={o} />
        <AboutCard o={o} />
      </div>
    </>
  );
}

// ── the KPI row ──────────────────────────────────────────────────────────────────────────────────────────────
function KpiRow({ tiles, days }: { tiles: KpiTile[]; days: Period }) {
  return (
    <ul className="ov-kpis" aria-label={`Key figures, last ${days} days`}>
      {tiles.map((t) => {
        const body = (
          <>
            <span className="kt-l">
              {t.label}
              {t.href ? <Icon name="right" size={13} /> : null}
            </span>
            <span className="kt-vr">
              <span className="kt-v">{t.value}</span>
              {t.change ? (
                <span className={`kt-ch ${t.tone ?? "neutral"}`} title={t.delta ?? undefined}>
                  {t.change}
                  <span className="sr-only">{t.delta!.slice(t.delta!.indexOf(" vs "))}</span>
                </span>
              ) : null}
            </span>
            <span className="kt-c">{t.context}</span>
            {t.delta && !t.change ? <span className="kt-d">{t.delta}</span> : null}
          </>
        );
        return (
          <li key={t.key}>
            {t.href ? (
              <Link className="kt" href={t.href}>
                {body}
              </Link>
            ) : (
              <div className="kt">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

// ── shared pieces ────────────────────────────────────────────────────────────────────────────────────────────
function Empty({ icon, children }: { icon: IconName; children: ReactNode }) {
  return (
    <div className="ovc-empty">
      <Icon name={icon} size={18} />
      <span>{children}</span>
    </div>
  );
}

function TableTwin({ caption, head, rows }: { caption: string; head: string[]; rows: (string | number)[][] }) {
  return (
    <details className="ovt">
      <summary>
        <Icon name="down" size={13} />
        Show as a table
      </summary>
      <div className="tbl-w">
        <table className="tbl">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              {head.map((h, i) => (
                <th key={h} scope="col" className={i > 0 ? "num" : undefined}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={String(r[0])}>
                {r.map((v, i) =>
                  i === 0 ? (
                    <th key={i} scope="row" data-label={head[0]}>
                      {v}
                    </th>
                  ) : (
                    <td key={i} className="num" data-label={head[i]}>
                      {v}
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

// ── requests per day ─────────────────────────────────────────────────────────────────────────────────────────
function RequestsCard({ o }: { o: Overview }) {
  const days = o.period.days;
  const series = [
    { mark: "mk-q", name: "Quoted", total: o.outcomes.quoted },
    { mark: "mk-e", name: "Escalated", total: o.outcomes.escalated },
    { mark: "mk-o", name: "Other — in progress or a run error", total: o.outcomes.in_progress + o.outcomes.error },
  ];
  const scale = niceTicks(Math.max(...o.requests.by_day.map((d) => d.received)), { integer: true });
  const columns: ChartColumn[] = o.requests.by_day.map((d) => ({
    key: d.day,
    label: dayLabel(d.day),
    long: dayLabel(d.day, "long"),
    parts: [
      { mark: "mk-q", name: "quoted", value: d.quoted, text: formatCount(d.quoted) },
      { mark: "mk-e", name: "escalated", value: d.escalated, text: formatCount(d.escalated) },
      { mark: "mk-o", name: "other", value: d.other, text: formatCount(d.other) },
    ],
    total: d.received,
    totalText: formatCount(d.received),
    aria: `${dayLabel(d.day, "long")}: ${d.received} received — ${d.quoted} quoted, ${d.escalated} escalated, ${d.other} other`,
  }));
  const today = o.requests.by_day.at(-1)?.received ?? 0;
  return (
    <section className="ovc req" aria-labelledby="ov-req">
      <div className="ovc-h">
        <div>
          <h2 id="ov-req">Requests per day</h2>
          <p className="ovc-s">
            <b>{formatCount(o.requests.total)}</b> received in the last {days} days · <b>{formatCount(today)}</b> today, by where each is now
          </p>
        </div>
        <ul className="lg-row" aria-label="Legend">
          {series.map((s) => (
            <li key={s.mark}>
              <span className={`sw ${s.mark}`} aria-hidden />
              {s.name.split(" — ")[0]} <b>{formatCount(s.total)}</b>
            </li>
          ))}
        </ul>
      </div>
      {o.requests.total === 0 ? (
        <Empty icon="inbox">
          {emptyCopy("requests", days)}
          {o.coverage.first_request_at === null ? " None has been received yet: the inbox fills as requests arrive." : null}
        </Empty>
      ) : (
        <>
          <ColumnChart
            columns={columns}
            top={scale.top}
            ticks={scale.ticks}
            tickText={formatCount}
            height={188}
            label={`Requests per day, last ${days} days: one point per day. Use the left and right arrow keys to read each day.`}
          />
          <TableTwin
            caption={`Requests per day, last ${days} days (UTC)`}
            head={["Day (UTC)", "Received", "Quoted", "Escalated", "Other"]}
            rows={[...o.requests.by_day].reverse().map((d) => [dayLabel(d.day, "long"), d.received, d.quoted, d.escalated, d.other])}
          />
        </>
      )}
    </section>
  );
}

// ── awaiting you ─────────────────────────────────────────────────────────────────────────────────────────────
function AwaitingCard({ o, reviewer }: { o: Overview; reviewer: boolean }) {
  const { now, items } = o.awaiting;
  return (
    <section className="ovc wait" aria-labelledby="ov-wait">
      <div className="ovc-h">
        <div>
          <h2 id="ov-wait">{reviewer ? "Awaiting you" : "Awaiting review"}</h2>
          <p className="ovc-s">
            <b>{formatCount(now)}</b> {now === 1 ? "quote is" : "quotes are"} ready for review{items.length > 1 ? " · oldest first" : ""}
          </p>
        </div>
        <Link className="ovc-a" href="/inbox?f=awaiting">
          Open the inbox
          <Icon name="right" size={13} />
        </Link>
      </div>
      {items.length === 0 ? (
        <Empty icon="check">{emptyCopy("awaiting", o.period.days)}</Empty>
      ) : (
        <ul className="aw">
          {items.map((i) => {
            const age = ageText(i.ready_at ?? i.received_at, o.period.as_of);
            const since = i.ready_at ? "ready" : "received";
            return (
              <li key={i.id}>
                <Link href={`/inbox?f=awaiting&sel=${i.id}`}>
                  <span className="sj">{i.subject ?? "(no subject)"}</span>
                  <span className="mt">
                    <span>{modeLabel(i.mode)}</span>
                    <span>{age === "just now" ? `${since} just now` : <>{since} <span className="num">{age}</span> ago</>}</span>
                    {i.flagged ? (
                      <span className="tg dng">
                        <Icon name="shield" size={12} />
                        Injection flagged
                      </span>
                    ) : null}
                  </span>
                  <Icon name="right" size={14} className="chev" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {now > items.length ? <p className="aw-more">and {formatCount(now - items.length)} more in the inbox</p> : null}
    </section>
  );
}

// ── quoted vs escalated ──────────────────────────────────────────────────────────────────────────────────────
function OutcomeCard({ o }: { o: Overview }) {
  const out = o.outcomes;
  const total = o.requests.total;
  const parts = [
    { key: "quoted", mark: "mk-q", name: "Quoted", n: out.quoted },
    { key: "escalated", mark: "mk-e", name: "Escalated", n: out.escalated },
    { key: "progress", mark: "mk-o", name: "In progress", n: out.in_progress },
    { key: "error", mark: "mk-x", name: "Run error", n: out.error },
  ];
  const aria = parts.map((p) => `${p.name} ${p.n} (${formatShare(p.n, total) ?? "0%"})`).join(", ");
  return (
    <section className="ovc out" aria-labelledby="ov-out">
      <div className="ovc-h">
        <div>
          <h2 id="ov-out">Quoted vs escalated</h2>
          <p className="ovc-s">
            The <b>{formatCount(total)}</b> {total === 1 ? "request" : "requests"} received in the last {o.period.days} days, by where each is now
          </p>
        </div>
      </div>
      {total === 0 ? (
        <Empty icon="layers">{emptyCopy("outcomes", o.period.days)}</Empty>
      ) : (
        <>
          <div className="sb" role="img" aria-label={aria}>
            {parts
              .filter((p) => p.n > 0)
              .map((p) => (
                <i key={p.key} className={`sb-p ${p.mark}`} style={{ flexGrow: p.n }} />
              ))}
          </div>
          <ul className="olist">
            {parts.map((p) => (
              <li key={p.key}>
                <span className={`sw ${p.mark}`} aria-hidden />
                <span>{p.name}</span>
                <span className="n">{formatCount(p.n)}</span>
                <span className="p">{formatShare(p.n, total)}</span>
                {p.key === "quoted" && p.n > 0 ? (
                  <span className="sub">
                    <b>{formatCount(out.awaiting_review)}</b> awaiting review · <b>{formatCount(out.sending)}</b> approved, sending · <b>{formatCount(out.sent)}</b> sent
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

// ── ranked bars ──────────────────────────────────────────────────────────────────────────────────────────────
function BarList({ rows, mark, of, label }: { rows: { key: string; name: string; n: number }[]; mark: string; of: number; label: string }) {
  const max = Math.max(...rows.map((r) => r.n), 1);
  return (
    <ul className="bl" aria-label={label}>
      {rows.map((r) => (
        <li key={r.key}>
          <span className="nm" title={r.name}>
            {r.name}
          </span>
          <span className="n">
            {formatCount(r.n)}
            <small>{formatShare(r.n, of)}</small>
          </span>
          <span className="tr" aria-hidden>
            <i className={`fl ${mark}`} style={{ width: `${(r.n / max) * 100}%` }} />
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Six rows at most; the tail folds into one "Other" row (the codes stay in the table). */
function fold<T extends { key: string; name: string; n: number }>(rows: T[], otherName: string): { key: string; name: string; n: number }[] {
  if (rows.length <= 6) return rows;
  const rest = rows.slice(5);
  return [...rows.slice(0, 5), { key: "__other", name: `${otherName} (${rest.length})`, n: rest.reduce((s, r) => s + r.n, 0) }];
}

function ReasonsCard({ o }: { o: Overview }) {
  const rows = o.escalation_reasons.map((r) => ({ key: r.reason ?? "__none", name: escalationLabel(r.reason), n: r.n }));
  return (
    <section className="ovc why" aria-labelledby="ov-why">
      <div className="ovc-h">
        <div>
          <h2 id="ov-why">Escalation reasons</h2>
          <p className="ovc-s">
            <b>{formatCount(o.outcomes.escalated)}</b> escalated in the last {o.period.days} days, by the reason the agent named
          </p>
        </div>
        {o.outcomes.escalated > 0 ? (
          <Link className="ovc-a" href="/inbox?f=escalated">
            Review
            <Icon name="right" size={13} />
          </Link>
        ) : null}
      </div>
      {rows.length === 0 ? (
        <Empty icon="check">{emptyCopy("reasons", o.period.days)}</Empty>
      ) : (
        <>
          <BarList rows={fold(rows, "Other reasons")} mark="mk-r" of={o.outcomes.escalated} label="Escalations by reason" />
          <TableTwin caption={`Escalation reasons, last ${o.period.days} days`} head={["Reason", "Escalated"]} rows={rows.map((r) => [r.name, r.n])} />
        </>
      )}
    </section>
  );
}

function ModesCard({ o }: { o: Overview }) {
  const rows = o.modes.map((m) => ({ key: m.mode ?? "__none", name: modeLabel(m.mode), n: m.n }));
  return (
    <section className="ovc mode" aria-labelledby="ov-mode">
      <div className="ovc-h">
        <div>
          <h2 id="ov-mode">Quotes by mode</h2>
          <p className="ovc-s">
            <b>{formatCount(o.outcomes.quoted)}</b> quoted in the last {o.period.days} days, by the first option&apos;s mode
          </p>
        </div>
      </div>
      {rows.length === 0 ? (
        <Empty icon="doc">{emptyCopy("modes", o.period.days)}</Empty>
      ) : (
        <>
          <BarList rows={fold(rows, "Other modes")} mark="mk-m" of={rows.reduce((s, r) => s + r.n, 0)} label="Quotes by mode" />
          <TableTwin caption={`Quotes by mode, last ${o.period.days} days`} head={["Mode", "Quotes"]} rows={rows.map((r) => [r.name, r.n])} />
        </>
      )}
    </section>
  );
}

// ── AI spend ─────────────────────────────────────────────────────────────────────────────────────────────────
const MONTH_NAME = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function SpendCard({ o }: { o: Overview }) {
  const sp = o.spend;
  const days = o.period.days;
  const max = Math.max(...sp.by_day.map((d) => d.usd));
  const scale = capScale(max, sp.caps.daily_usd);
  const d = delta({ current: sp.total_usd, previous: sp.previous_usd, previousSamples: sp.previous_runs, recordedSince: o.coverage.first_spend_at, previousFrom: o.period.previous_from, better: "neither" });
  const dText = sp.runs > 0 ? deltaText(d, days, (n) => formatUsd(n)) : null;
  const columns: ChartColumn[] = sp.by_day.map((x) => ({
    key: x.day,
    label: dayLabel(x.day),
    long: dayLabel(x.day, "long"),
    parts: [{ mark: "mk-s", name: x.runs === 1 ? "1 run" : `${formatCount(x.runs)} runs`, value: x.usd, text: formatUsd(x.usd) }],
    total: x.usd,
    totalText: formatUsd(x.usd),
    aria: `${dayLabel(x.day, "long")}: ${formatUsd(x.usd)} estimated, ${x.runs} ${x.runs === 1 ? "run" : "runs"}`,
  }));
  const month = MONTH_NAME[Number(sp.month.slice(5, 7)) - 1] ?? sp.month;
  const monthly = sp.caps.monthly_usd;
  const used = monthly ? sp.month_to_date_usd / monthly : null;
  const meterMark = used === null ? "mk-meter" : used >= 1 ? "mk-x" : used >= 0.8 ? "mk-e" : "mk-meter";
  return (
    <section className="ovc spend" aria-labelledby="ov-spend">
      <div className="ovc-h">
        <div>
          <h2 id="ov-spend">AI spend per day</h2>
          <p className="ovc-s">
            <b>{formatUsd(sp.total_usd)}</b> across <b>{formatCount(sp.runs)}</b> {sp.runs === 1 ? "run" : "runs"} in the last {days} days
            {dText ? ` · ${dText}` : ""}
          </p>
        </div>
        <span className="ov-meta">Estimated from placeholder prices, not billing</span>
      </div>
      {sp.runs === 0 ? (
        <Empty icon="bars">{emptyCopy("spend", days)}</Empty>
      ) : (
        <>
          {scale.cap?.placement === "above" ? (
            <p className="cc-note">
              <i className="rule" aria-hidden />
              Daily cap {formatUsdTick(sp.caps.daily_usd!, 0.01)} is above this scale: the highest day used {formatShare(max, sp.caps.daily_usd!) ?? "0%"} of it.
            </p>
          ) : sp.caps.daily_usd === null ? (
            <p className="cc-note">No daily cap is stored.</p>
          ) : null}
          <ColumnChart
            columns={columns}
            top={scale.top}
            ticks={scale.ticks}
            tickText={(n) => formatUsdTick(n, scale.ticks[1]! - scale.ticks[0]!)}
            height={150}
            label={`Estimated AI spend per day, last ${days} days: one point per day. Use the left and right arrow keys to read each day.`}
            cap={scale.cap?.placement === "inside" ? { at: scale.cap.at, text: `Daily cap ${formatUsdTick(sp.caps.daily_usd!, 0.01)}` } : null}
          />
          <TableTwin
            caption={`Estimated AI spend per day, last ${days} days (UTC)`}
            head={["Day (UTC)", "Estimated USD", "Runs"]}
            rows={[...sp.by_day].reverse().map((x) => [dayLabel(x.day, "long"), formatUsd(x.usd), x.runs])}
          />
        </>
      )}
      <div className="mtd">
        <span>{month} so far (UTC)</span>
        <span>
          <b>{formatUsd(sp.month_to_date_usd)}</b>
          {monthly ? (
            <>
              {" "}
              of {formatUsdTick(monthly, 0.01)} monthly cap <span className="p">· {formatShare(sp.month_to_date_usd, monthly) ?? "0%"}</span>
            </>
          ) : (
            " · no monthly cap stored"
          )}
        </span>
        {monthly ? (
          <div className="meter" role="meter" aria-label={`${month}'s AI spend against the monthly cap`} aria-valuemin={0} aria-valuemax={monthly} aria-valuenow={Math.min(sp.month_to_date_usd, monthly)} aria-valuetext={`${formatUsd(sp.month_to_date_usd)} of ${formatUsd(monthly)}`}>
            <i className={meterMark} style={{ width: `${Math.min(100, (used ?? 0) * 100)}%` }} />
          </div>
        ) : null}
        {used !== null && used >= 0.8 ? (
          <span className="ovc-f" style={{ gridColumn: "1 / -1", display: "flex", alignItems: "center", gap: 6 }}>
            <Icon name="alert" size={13} />
            {used >= 1 ? "Over the monthly cap." : "Near the monthly cap."}
          </span>
        ) : null}
      </div>
      <p className="ovc-f">
        {sp.caps.daily_usd === null && monthly === null ? "No spend caps are stored for this company." : "Caps are set in Settings and stored; nothing enforces them yet."}
      </p>
    </section>
  );
}

// ── how the figures are counted ──────────────────────────────────────────────────────────────────────────────
function AboutCard({ o }: { o: Overview }) {
  const days = o.period.days;
  return (
    <section className="ovc about" aria-labelledby="ov-about">
      <div className="ovc-h">
        <div>
          <h2 id="ov-about">How these figures are counted</h2>
          <p className="ovc-s">As of {stamp(o.period.as_of)}</p>
        </div>
      </div>
      <dl className="dl">
        <div>
          <dt>Days</dt>
          <dd>UTC calendar days, today included. No company time zone is stored yet.</dd>
        </div>
        <div>
          <dt>Requests</dt>
          <dd>Counted on the day QuoteAgent received them, with where each is now.</dd>
        </div>
        <div>
          <dt>Time to quote · time to approval</dt>
          <dd>Received → the draft was ready · ready → a reviewer approved it. Medians of the period&apos;s requests.</dd>
        </div>
        <div>
          <dt>Comparisons</dt>
          <dd>Against the {days} days before, over the same span. Shown only when that period has data and was fully recorded.</dd>
        </div>
        <div>
          <dt>AI spend</dt>
          <dd>The cost each run recorded, at placeholder per-token prices: a direction, not a bill.</dd>
        </div>
      </dl>
    </section>
  );
}

// ── when the read fails ──────────────────────────────────────────────────────────────────────────────────────
function OverviewError({ period }: { period: Period }) {
  return (
    <div className="state err" role="alert">
      <span className="state-ic" aria-hidden>
        <Icon name="alert" size={20} />
      </span>
      <h2 className="state-title">The overview could not be read</h2>
      <p>Its figures did not come back from the database. No figure is shown rather than a wrong one. Every other page works, and the inbox is one click away.</p>
      <div className="state-acts">
        <Link href="/inbox" className="btn primary">
          Open the inbox
        </Link>
        <a href={periodHref(period)} className="btn">
          <Icon name="refresh" size={14} />
          Try again
        </a>
      </div>
    </div>
  );
}
