import Link from "next/link";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "../../lib/supabase/server";
import { navCountsForTenant, pageIndex, param } from "../../src/lib/dashboard";
import { countPendingImports, diffSummary, listRateImports } from "../../src/lib/rates";
import { dateRange, stampUtc } from "../../src/lib/rate-display";
import { readRole } from "../../src/lib/roles";
import { AppShell } from "../components/AppShell";
import { Icon } from "../components/Icon";
import { Pager } from "../components/RequestList";
import { RateChip, RatesTabs } from "../components/RateParts";

export const dynamic = "force-dynamic";

/** The caller's rate imports, newest first, keyset-paged — read through rate_import_list (0042): counts only. */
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

  const [page, counts, role, pending] = await Promise.all([
    listRateImports(supabase, { page: pageIndex(params.page), after: param(params.after), before: param(params.before) }),
    navCountsForTenant(supabase),
    readRole(supabase),
    countPendingImports(supabase),
  ]);
  const n = page.items.length;

  return (
    <AppShell
      active="rates"
      userEmail={user.email ?? ""}
      role={role}
      title="Rates"
      subtitle="Uploaded rate sheets: review each report, acknowledge its warnings, then activate. Amounts never leave the database."
      counts={counts}
    >
      <div className="pg">
        <div className="pg-bar">
          <RatesTabs active="imports" pending={pending} />
          {pending ? (
            <span className="pg-note">
              <span className="dot wrn" aria-hidden />
              {pending} import{pending === 1 ? "" : "s"} awaiting a decision
            </span>
          ) : null}
        </div>
        {n === 0 ? (
          <div className="state">
            <span className="state-ic" aria-hidden>
              <Icon name="sheet" size={20} />
            </span>
            <h2 className="state-title">No rate imports yet</h2>
            <p>An import appears here once a rate sheet has been run through a saved mapping (the rates CLI&apos;s --upload).</p>
          </div>
        ) : (
          <div className="tbl-w">
            <table className="tbl imports">
              <thead>
                <tr>
                  <th scope="col">File</th>
                  <th scope="col">Status</th>
                  <th scope="col">Valid</th>
                  <th scope="col" className="num">
                    Lines
                  </th>
                  <th scope="col" className="num">
                    Issues
                  </th>
                  <th scope="col">Diff</th>
                  <th scope="col">Uploaded</th>
                </tr>
              </thead>
              <tbody>
                {page.items.map((i) => (
                  <tr key={i.id}>
                    <td className="t-file" data-label="File">
                      <Link href={`/rates/${i.id}`} className="t-a">
                        <Icon name="sheet" size={15} />
                        <span>
                          <b>{i.file_name}</b>
                          <small className="mono">
                            {i.mapping_id} v{i.mapping_version}
                          </small>
                        </span>
                      </Link>
                    </td>
                    <td data-label="Status">
                      <RateChip chip={i.chip} />
                    </td>
                    <td className="nowrap" data-label="Valid">
                      {i.valid_from ? dateRange(i.valid_from, i.valid_to) : <span className="muted">—</span>}
                    </td>
                    <td className="num" data-label="Lines">
                      {i.lines}
                      <small className="muted"> · {i.tariffs} tariff{i.tariffs === 1 ? "" : "s"}</small>
                    </td>
                    <td className="num" data-label="Issues">
                      {i.blocking ? <span className="cnt dng">{i.blocking} blocking</span> : null}
                      {i.warnings ? (
                        <span className={`cnt ${i.status === "ready" || i.status === "blocked" ? "wrn" : "done"}`}>
                          {i.warnings} warning{i.warnings === 1 ? "" : "s"}
                          {i.activated_at ? " · acknowledged" : ""}
                        </span>
                      ) : null}
                      {!i.blocking && !i.warnings ? <span className="muted">none</span> : null}
                    </td>
                    <td className="muted" data-label="Diff">
                      {diffSummary(i.diff)}
                    </td>
                    <td className="nowrap muted" data-label="Uploaded">
                      {stampUtc(i.created_at)}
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
