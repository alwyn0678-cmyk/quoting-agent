import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "../../lib/supabase/server";
import {
  listRequestsForTenant,
  getRequestForTenant,
  navCountsForTenant,
  pageIndex,
  param,
  pageSummary,
  type ListOptions,
} from "../../src/lib/dashboard";
import { canReview, readRole } from "../../src/lib/roles";
import { AppShell } from "../components/AppShell";
import { RequestList, type RowItem } from "../components/RequestList";
import { QuoteDetail } from "../components/QuoteDetail";

export const dynamic = "force-dynamic";

/** Active requests that produced a quote — filtered in the query, so every page is a full page of quotes. */
const TAB: ListOptions = { quotedOnly: true };

export default async function QuotesPage({
  searchParams,
}: {
  searchParams: Promise<{ sel?: string | string[]; page?: string | string[]; after?: string | string[]; before?: string | string[] }>;
}) {
  const params = await searchParams;
  const selectedId = Array.isArray(params.sel) ? params.sel[0] ?? null : params.sel ?? null;
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const [page, counts, role] = await Promise.all([
    listRequestsForTenant(supabase, { ...TAB, page: pageIndex(params.page), after: param(params.after), before: param(params.before) }),
    navCountsForTenant(supabase),
    readRole(supabase),
  ]);
  const quotes = page.views;
  const selected =
    quotes.find((r) => r.id === selectedId) ?? (selectedId ? await getRequestForTenant(supabase, selectedId, TAB) : null);
  const rows: RowItem[] = quotes.map((r) => ({
    id: r.id,
    title: r.from_email ?? "(unknown sender)",
    subtitle: r.quote?.headline ?? "",
    status: r.status,
    amount: r.quote?.total ?? undefined,
    flag: r.injection_flag,
  }));

  return (
    <AppShell
      active="quotes"
      userEmail={user.email ?? ""}
      role={role}
      title="Quotations"
      subtitle={`${pageSummary(page, "quote")} · ${counts.quotes} awaiting review`}
      counts={counts}
    >
      <RequestList rows={rows} selectedId={selectedId} hrefBase="/quotes" page={page.page} older={page.older} newer={page.newer} at={{ after: param(params.after), before: param(params.before) }} />
      {selected ? (
        <QuoteDetail r={selected} canApprove={canReview(role)} />
      ) : (
        <div className="detail empty">Select a quotation to review.</div>
      )}
    </AppShell>
  );
}
