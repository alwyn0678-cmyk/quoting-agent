import { createSupabaseServerClient } from "../../../lib/supabase/server";
import { kpiTiles, readOverview, type Overview, type Period } from "../../../src/lib/overview";
import { AboutCard, AwaitingCard, KpiRow, ModesCard, OutcomeCard, OverviewError, ReasonsCard, RequestsCard, SpendCard } from "./Cards";

/**
 * The Overview's figures, read once per period through overview_kpis (migration 0043 — aggregates only, the caller's
 * tenant, any role) and rendered on the server by the cards (./Cards). Every number on the page is the database's figure
 * or a deterministic format of it (src/lib/overview.ts); nothing here aggregates rows. A failed or untrusted read shows
 * an error state — never zeros.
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
