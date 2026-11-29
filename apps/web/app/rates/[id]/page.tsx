import Link from "next/link";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "../../../lib/supabase/server";
import { navCountsForTenant } from "../../../src/lib/dashboard";
import { diffQuery, getRateImport } from "../../../src/lib/rates";
import { readRole } from "../../../src/lib/roles";
import { AppShell } from "../../components/AppShell";
import { Icon } from "../../components/Icon";
import { ImportReview } from "../../components/rates/ImportReview";

export const dynamic = "force-dynamic";

/** One rate import's review and the reviewer's act (activate / reject), read through rate_import_report (0042). */
export default async function RateImportPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ b?: string | string[]; rows?: string | string[]; o?: string | string[]; lanes?: string | string[] }>;
}) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const query = diffQuery(sp);
  const [view, counts, role] = await Promise.all([getRateImport(supabase, id, query), navCountsForTenant(supabase), readRole(supabase)]);

  return (
    <AppShell active="rates" userEmail={user.email ?? ""} role={role} title="Rate import" counts={counts} variant="review">
      {view ? (
        <ImportReview view={view} role={role} query={query} />
      ) : (
        <div className="state-page">
          <div className="state">
            <span className="state-ic" aria-hidden>
              <Icon name="sheet" size={20} />
            </span>
            <h1 className="state-title">Import not found</h1>
            <p>This import does not exist, or it belongs to another company.</p>
            <Link href="/rates" className="btn">
              <Icon name="left" size={14} />
              All imports
            </Link>
          </div>
        </div>
      )}
    </AppShell>
  );
}
