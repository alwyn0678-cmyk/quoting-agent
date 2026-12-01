import Link from "next/link";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "../../lib/supabase/server";
import {
  ACTIVITY_GROUPS, KIND_LABEL, activityHref, activitySentence, parseActivityQuery, readFeed, type ActivityItem, type ActivityKind, type Feed,
} from "../../src/lib/activity";
import { historyHref } from "../../src/lib/customers";
import { navCountsForTenant } from "../../src/lib/dashboard";
import { readRole } from "../../src/lib/roles";
import { readTeam, type Member } from "../../src/lib/team";
import { AppShell } from "../components/AppShell";
import { Icon, type IconName } from "../components/Icon";

export const dynamic = "force-dynamic";

type Params = Record<string, string | string[] | undefined>;

const GROUP_ICON: Record<string, IconName> = { Quotes: "doc", Rates: "grid", Team: "team", Settings: "sliders" };
const iconOf = (k: ActivityKind): IconName => GROUP_ICON[ACTIVITY_GROUPS.find((g) => g.kinds.includes(k))!.label] ?? "pulse";
const TONE: Partial<Record<ActivityKind, string>> = { escalated: "wrn", run_error: "dng", send_returned: "wrn", member_removed: "dng", invitation_revoked: "dng", rate_import_rejected: "wrn" };

/** "Sunday 29 November 2026" and "15:04" in the company's zone. */
function localParts(iso: string, zone: string): { day: string; time: string } {
  const d = new Date(iso);
  try {
    return {
      day: new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(d),
      time: new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d),
    };
  } catch {
    return { day: iso.slice(0, 10), time: iso.slice(11, 16) };
  }
}

function Row({ item, zone }: { item: ActivityItem; zone: string }) {
  const { time } = localParts(item.at, zone);
  return (
    <li className="ac-row">
      <span className={`ac-ic ${TONE[item.kind] ?? ""}`} aria-hidden>
        <Icon name={iconOf(item.kind)} size={15} />
      </span>
      <span className="ac-tx">
        <span className="ac-s">{activitySentence(item)}</span>
        <span className="ac-m">
          <time dateTime={item.at}>{time}</time>
          <span>{KIND_LABEL[item.kind]}</span>
          {item.actor.type === "system" ? <span>automatic</span> : null}
        </span>
      </span>
      {item.request ? (
        <Link className="btn small ghost ac-go" href={historyHref(item.request)} aria-label={`Open the request: ${item.request.subject ?? "no subject"}`}>
          Open
          <Icon name="right" size={13} />
        </Link>
      ) : item.kind.startsWith("rate_import") && typeof item.detail.import_id === "string" ? (
        <Link className="btn small ghost ac-go" href={`/rates/${item.detail.import_id}`} aria-label="Open the rate import">
          Open
          <Icon name="right" size={13} />
        </Link>
      ) : null}
    </li>
  );
}

/**
 * Activity (dashboard Stage 5): who did what, when — the company's audit log as a timeline, read through activity_feed
 * (migration 0045: the caller's company, any role; allowlisted fields — never a cost, a hash or an email body). Filters by
 * type, person and the company's local days live in the URL; pages follow a keyset cursor (?before=), newest first.
 */
export default async function ActivityPage({ searchParams }: { searchParams: Promise<Params> }) {
  const q = parseActivityQuery(await searchParams);
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const [counts, role] = await Promise.all([navCountsForTenant(supabase), readRole(supabase)]);
  let feed: Feed | null = null;
  let people: Member[] = [];
  if (role) {
    const [f, t] = await Promise.allSettled([readFeed(supabase, q), readTeam(supabase)]);
    if (f.status === "fulfilled") feed = f.value;
    else console.error("activity: activity_feed could not be read", f.reason);
    if (t.status === "fulfilled") people = t.value.members;
  }
  const filtered = q.kinds.length > 0 || q.person !== null || q.from !== null || q.to !== null;
  const zone = feed?.tz ?? "UTC";
  const days: { day: string; items: ActivityItem[] }[] = [];
  for (const i of feed?.items ?? []) {
    const { day } = localParts(i.at, zone);
    if (days.at(-1)?.day === day) days.at(-1)!.items.push(i);
    else days.push({ day, items: [i] });
  }

  return (
    <AppShell active="activity" userEmail={user.email ?? ""} role={role} title="Activity"
              subtitle={feed ? `Who did what, and when · times in ${feed.tz}` : "Who did what, and when"} counts={counts}>
      <div className="cu ac">
        <form className="card ac-filters" method="get" action="/activity" role="search" aria-label="Filter the activity">
          <div className="tm-field">
            <label htmlFor="ac-kind">Type</label>
            <select id="ac-kind" name="kind" defaultValue={q.kinds[0] ?? ""}>
              <option value="">All activity</option>
              {ACTIVITY_GROUPS.map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {g.kinds.map((k) => (
                    <option key={k} value={k}>
                      {KIND_LABEL[k]}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>
          <div className="tm-field">
            <label htmlFor="ac-person">Person</label>
            <select id="ac-person" name="person" defaultValue={q.person ?? ""}>
              <option value="">Everyone</option>
              <option value="system">QuoteAgent (automatic)</option>
              {people.map((m) => (
                <option key={m.user_id} value={m.user_id}>
                  {m.email}
                  {m.removed_at ? " (removed)" : ""}
                </option>
              ))}
            </select>
          </div>
          <div className="tm-field">
            <label htmlFor="ac-from">From</label>
            <input id="ac-from" type="date" name="from" defaultValue={q.from ?? ""} />
          </div>
          <div className="tm-field">
            <label htmlFor="ac-to">To</label>
            <input id="ac-to" type="date" name="to" defaultValue={q.to ?? ""} />
          </div>
          <div className="ac-fa">
            <button type="submit" className="btn primary small">
              Apply
            </button>
            {filtered ? (
              <Link className="btn small ghost" href="/activity">
                Clear
              </Link>
            ) : null}
          </div>
        </form>

        {!role ? (
          <div className="state">
            <span className="state-ic" aria-hidden>
              <Icon name="lock" size={20} />
            </span>
            <h2 className="state-title">No company role</h2>
            <p>Your account is not a member of a company, or its access was removed.</p>
          </div>
        ) : !feed ? (
          <div className="state">
            <span className="state-ic" aria-hidden>
              <Icon name="alert" size={20} />
            </span>
            <h2 className="state-title">The activity could not be read</h2>
            <p>Nothing was lost: the page could not load the timeline. Reload to try again.</p>
          </div>
        ) : feed.items.length === 0 ? (
          <div className="state">
            <span className="state-ic" aria-hidden>
              <Icon name="pulse" size={20} />
            </span>
            <h2 className="state-title">{filtered || q.before ? "Nothing matches" : "No activity yet"}</h2>
            <p>
              {filtered || q.before
                ? "No recorded activity matches these filters. Widen the dates or choose another type or person."
                : "Approvals, sends, re-runs, rate imports, settings versions, role changes and invitations appear here as they happen."}
            </p>
          </div>
        ) : (
          <>
            {days.map((d) => (
              <section key={d.day} className="ac-day" aria-label={d.day}>
                <h2 className="tm-sh">{d.day}</h2>
                <ol className="card ac-list">
                  {d.items.map((i) => (
                    <Row key={i.seq} item={i} zone={zone} />
                  ))}
                </ol>
              </section>
            ))}
            <nav className="cu-pager" aria-label="Pages">
              {q.before ? (
                <Link className="btn small" href={activityHref({ ...q, before: null })}>
                  <Icon name="left" size={13} />
                  Newest
                </Link>
              ) : (
                <span />
              )}
              {feed.next ? (
                <Link className="btn small" href={activityHref({ ...q, before: feed.next })}>
                  Older
                  <Icon name="right" size={13} />
                </Link>
              ) : (
                <span className="muted">The beginning of the recorded activity</span>
              )}
            </nav>
          </>
        )}
      </div>
    </AppShell>
  );
}
