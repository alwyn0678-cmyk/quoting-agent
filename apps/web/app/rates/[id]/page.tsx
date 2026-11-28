import Link from "next/link";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "../../../lib/supabase/server";
import { navCountsForTenant } from "../../../src/lib/dashboard";
import { getRateImport, relatedSnapshots } from "../../../src/lib/rates";
import { canReview, readRole } from "../../../src/lib/roles";
import { AppShell } from "../../components/AppShell";
import { ImportReport } from "../../components/ImportReport";

export const dynamic = "force-dynamic";

/** One rate import's report and the reviewer's act (activate / reject). RLS decides what is visible. */
export default async function RateImportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const [view, counts, role] = await Promise.all([getRateImport(supabase, id), navCountsForTenant(supabase), readRole(supabase)]);
  const related = view ? await relatedSnapshots(supabase, view) : null;

  return (
    <AppShell
      active="rates"
      userEmail={user.email ?? ""}
      role={role}
      title="Rate import"
      subtitle={view ? `${view.mapping_id} v${view.mapping_version} · ${view.chip.text}` : "Not found"}
      counts={counts}
    >
      {view && related ? (
        <ImportReport view={view} related={related} canReview={canReview(role)} />
      ) : (
        <div className="ratewrap">
          <Link href="/rates" className="back">
            ← All imports
          </Link>
          <div className="empty">This import does not exist or is not visible to your account.</div>
        </div>
      )}
    </AppShell>
  );
}
