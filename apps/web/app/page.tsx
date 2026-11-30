import { redirect } from "next/navigation";
import { Suspense } from "react";
import { createSupabaseServerClient } from "../lib/supabase/server";
import { navCountsForTenant } from "../src/lib/dashboard";
import { legacyInboxHref } from "../src/lib/nav";
import { parsePeriod } from "../src/lib/overview";
import { canEditSettings, canReview, readRole } from "../src/lib/roles";
import { AppShell } from "./components/AppShell";
import { OverviewBody } from "./components/overview/OverviewBody";
import { OverviewFrame } from "./components/overview/OverviewFrame";
import { OverviewSkeleton } from "./components/overview/OverviewSkeleton";

export const dynamic = "force-dynamic";

type Params = Record<string, string | string[] | undefined>;

/**
 * The Overview — the landing page after sign-in (dashboard Stage 3): the quote desk's figures for the last 7, 30 or
 * 90 days (?period=7d|30d|90d, 30 by default), read from overview_kpis (migration 0043). The shell renders at once; the
 * figures stream in behind the page's own skeleton. An inbox link from before the Overview took "/" ("/?sel=…") is
 * forwarded to /inbox.
 */
export default async function OverviewPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const legacy = legacyInboxHref(params);
  if (legacy) redirect(legacy);
  const period = parsePeriod(params.period);

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const [counts, role] = await Promise.all([navCountsForTenant(supabase), readRole(supabase)]);

  return (
    <AppShell active="overview" userEmail={user.email ?? ""} role={role} title="Overview" subtitle={`Your quote desk over the last ${period} days`} counts={counts} live="calm">
      <OverviewFrame period={period}>
        <Suspense fallback={<OverviewSkeleton />}>
          <OverviewBody period={period} reviewer={canReview(role)} owner={canEditSettings(role)} />
        </Suspense>
      </OverviewFrame>
    </AppShell>
  );
}
