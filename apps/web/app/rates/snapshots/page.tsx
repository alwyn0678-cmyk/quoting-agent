import Link from "next/link";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "../../../lib/supabase/server";
import { navCountsForTenant } from "../../../src/lib/dashboard";
import { countPendingImports, listSnapshots, SNAPSHOT_LIMIT } from "../../../src/lib/rates";
import { dateRange, dayText, stampUtc } from "../../../src/lib/rate-display";
import { readRole } from "../../../src/lib/roles";
import { AppShell } from "../../components/AppShell";
import { Icon } from "../../components/Icon";
import { RateChip, RatesTabs } from "../../components/RateParts";

export const dynamic = "force-dynamic";

/** The tenant's activated tariff snapshots per mode — read through rate_snapshot_list (0042): never a tariff's lines. */
export default async function SnapshotsPage() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const [view, counts, role, pending] = await Promise.all([listSnapshots(supabase), navCountsForTenant(supabase), readRole(supabase), countPendingImports(supabase)]);
  const active = view.groups.reduce((n, g) => n + g.snapshots.filter((s) => s.status === "active").length, 0);

  return (
    <AppShell
      active="rates"
      userEmail={user.email ?? ""}
      role={role}
      title="Rates"
      subtitle="Activated tariff snapshots per mode: active ones price new quotes; superseded ones stay, because receipts name them."
      counts={counts}
    >
      <div className="pg">
        <div className="pg-bar">
          <RatesTabs active="snapshots" pending={pending} />
          {view.groups.length > 0 ? (
            <span className="pg-note">
              <span className="dot acc" aria-hidden />
              {active} active snapshot{active === 1 ? "" : "s"} across {view.groups.length} mode{view.groups.length === 1 ? "" : "s"}
            </span>
          ) : null}
        </div>
        {view.groups.length === 0 ? (
          <div className="state">
            <span className="state-ic" aria-hidden>
              <Icon name="layers" size={20} />
            </span>
            <h2 className="state-title">No tariff is active yet</h2>
            <p>A snapshot is written when a reviewer or the owner activates a rate import.</p>
            <Link href="/rates" className="btn">
              Review imports
            </Link>
          </div>
        ) : null}
        {view.groups.map((g) => (
          <section key={g.mode} className="snap-g" aria-labelledby={`m-${g.mode}`}>
            <h2 className="snap-h" id={`m-${g.mode}`}>
              <span className="mode">{g.mode}</span>
              <small>
                {g.snapshots.filter((s) => s.status === "active").length} active · {g.snapshots.filter((s) => s.status !== "active").length} superseded
              </small>
            </h2>
            <div className="tbl-w">
              <table className="tbl snaps">
                <thead>
                  <tr>
                    <th scope="col">Tariff</th>
                    <th scope="col">Status</th>
                    <th scope="col">Valid</th>
                    <th scope="col" className="num">
                      Lines
                    </th>
                    <th scope="col">Activated</th>
                    <th scope="col">From import</th>
                  </tr>
                </thead>
                <tbody>
                  {g.snapshots.map((s) => (
                    <tr key={s.id} className={s.status === "active" ? "" : "past"}>
                      <td data-label="Tariff">
                        <b className="mono">{s.tariff_id}</b>
                        <small className="muted mono"> {s.version}</small>
                      </td>
                      <td data-label="Status">
                        <RateChip chip={s.chip} />
                        {s.superseded_from ? <small className="muted"> from {dayText(s.superseded_from)}</small> : null}
                      </td>
                      <td className="nowrap" data-label="Valid">
                        {dateRange(s.valid_from, s.valid_to)}
                        {s.reviewer_valid_to ? <small className="muted" title="The reviewer typed this end date (until further notice)"> · end set at activation</small> : null}
                      </td>
                      <td className="num" data-label="Lines">
                        {s.lines}
                      </td>
                      <td data-label="Activated">
                        <span className="nowrap">{stampUtc(s.activated_at)}</span>
                        <small className="muted blk">{s.activated_by_email ?? "(unknown reviewer)"}</small>
                      </td>
                      <td data-label="From import">
                        <Link href={`/rates/${s.import_id}`} className="t-a sm">
                          {s.file_name ?? "Report"}
                          <Icon name="right" size={12} />
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ))}
        {view.truncated ? <p className="pg-foot">Showing the {SNAPSHOT_LIMIT} most relevant snapshots (active first, then newest).</p> : null}
      </div>
    </AppShell>
  );
}
