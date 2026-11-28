import Link from "next/link";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "../../../lib/supabase/server";
import { navCountsForTenant } from "../../../src/lib/dashboard";
import { listSnapshots, SNAPSHOT_LIMIT } from "../../../src/lib/rates";
import { utc } from "../../../src/lib/format";
import { readRole } from "../../../src/lib/roles";
import { AppShell } from "../../components/AppShell";
import { RateChip, RatesTabs } from "../../components/RateParts";

export const dynamic = "force-dynamic";

/** The tenant's activated tariff snapshots per mode: what prices quotes now, and what it replaced. */
export default async function SnapshotsPage() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const [view, counts, role] = await Promise.all([listSnapshots(supabase), navCountsForTenant(supabase), readRole(supabase)]);

  return (
    <AppShell
      active="rates"
      userEmail={user.email ?? ""}
      role={role}
      title="Rates"
      subtitle="Activated tariff snapshots per mode — active ones price quotes; superseded ones stay for receipts"
      counts={counts}
    >
      <div className="ratewrap">
        <RatesTabs active="snapshots" />
        {view.groups.length === 0 ? <div className="empty">No tariff has been activated yet.</div> : null}
        {view.groups.map((g) => (
          <section key={g.mode}>
            <div className="sectlabel">
              {g.mode} · {g.snapshots.filter((s) => s.status === "active").length} active
            </div>
            <div className="tablewrap">
              <table className="rt">
                <thead>
                  <tr>
                    <th>Tariff</th>
                    <th>Version</th>
                    <th>Status</th>
                    <th>Valid</th>
                    <th>Superseded from</th>
                    <th>Activated by</th>
                    <th>Import</th>
                  </tr>
                </thead>
                <tbody>
                  {g.snapshots.map((s) => (
                    <tr key={s.id} className={s.status === "active" ? "" : "past"}>
                      <td className="mono">{s.tariff_id}</td>
                      <td>{s.version}</td>
                      <td>
                        <RateChip chip={s.chip} />
                      </td>
                      <td className="nowrap">
                        {s.valid_from} → {s.valid_to}
                      </td>
                      <td>{s.superseded_from ?? <span className="muted">—</span>}</td>
                      <td>
                        <div>{s.activated_by_email ?? "(unknown reviewer)"}</div>
                        <div className="muted">{utc(s.activated_at)}</div>
                      </td>
                      <td>
                        <Link href={`/rates/${s.import_id}`}>Report →</Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ))}
        {view.truncated ? (
          <p className="costnote">Showing the {SNAPSHOT_LIMIT} most relevant snapshots (active first, then newest).</p>
        ) : null}
      </div>
    </AppShell>
  );
}
