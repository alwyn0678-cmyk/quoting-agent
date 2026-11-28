import Link from "next/link";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "../../lib/supabase/server";
import { navCountsForTenant, pageIndex, param } from "../../src/lib/dashboard";
import { diffSummary, listRateImports } from "../../src/lib/rates";
import { utc } from "../../src/lib/format";
import { readRole } from "../../src/lib/roles";
import { AppShell } from "../components/AppShell";
import { Pager } from "../components/RequestList";
import { RateChip, RatesTabs } from "../components/RateParts";

export const dynamic = "force-dynamic";

/** Rate imports of the caller's tenant (RLS), newest first, keyset-paged. */
export default async function RatesPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string | string[]; after?: string | string[]; before?: string | string[] }>;
}) {
  const params = await searchParams;
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const [page, counts, role] = await Promise.all([
    listRateImports(supabase, { page: pageIndex(params.page), after: param(params.after), before: param(params.before) }),
    navCountsForTenant(supabase),
    readRole(supabase),
  ]);
  const n = page.items.length;

  return (
    <AppShell
      active="rates"
      userEmail={user.email ?? ""}
      role={role}
      title="Rates"
      subtitle={`Uploaded rate sheets — review the report, then activate${n ? ` · ${n} import${n === 1 ? "" : "s"} on this page` : ""}`}
      counts={counts}
    >
      <div className="ratewrap">
        <RatesTabs active="imports" />
        {n === 0 ? (
          <div className="empty">
            No rate imports yet. An import appears here once a rate sheet has been run through a saved mapping.
          </div>
        ) : (
          <div className="tablewrap">
            <table className="rt imports">
              <thead>
                <tr>
                  <th>File</th>
                  <th>Mapping</th>
                  <th>Uploaded (UTC)</th>
                  <th>Status</th>
                  <th className="num">Blocking</th>
                  <th className="num">Warnings</th>
                  <th>Diff</th>
                </tr>
              </thead>
              <tbody>
                {page.items.map((i) => (
                  <tr key={i.id}>
                    <td className="file" data-label="File">
                      <Link href={`/rates/${i.id}`}>{i.file_name}</Link>
                    </td>
                    <td className="mono" data-label="Mapping">
                      {i.mapping_id} <span className="muted">v{i.mapping_version}</span>
                    </td>
                    <td className="nowrap" data-label="Uploaded">
                      {utc(i.created_at)}
                    </td>
                    <td data-label="Status">
                      <RateChip chip={i.chip} />
                    </td>
                    <td className={`num ${i.blocking ? "bad" : ""}`} data-label="Blocking">
                      {i.blocking ?? "—"}
                    </td>
                    <td className={`num ${i.warnings ? "warnn" : ""}`} data-label="Warnings">
                      {i.warnings ?? "—"}
                    </td>
                    <td className="muted" data-label="Diff">
                      {diffSummary(i.diff)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager hrefBase="/rates" page={page.page} older={page.older} newer={page.newer} />
      </div>
    </AppShell>
  );
}
