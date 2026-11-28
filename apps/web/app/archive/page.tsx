import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "../../lib/supabase/server";
import {
  listRequestsForTenant,
  getRequestForTenant,
  navCountsForTenant,
  pageIndex,
  param,
  type ListOptions,
} from "../../src/lib/dashboard";
import { canReview, readRole } from "../../src/lib/roles";
import { AppShell } from "../components/AppShell";
import { RequestList, type RowItem } from "../components/RequestList";
import { ArchiveDetail } from "../components/ArchiveDetail";

export const dynamic = "force-dynamic";

const TAB: ListOptions = { archived: true };

export default async function ArchivePage({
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
  const archived = page.views;
  const selected =
    archived.find((r) => r.id === selectedId) ?? (selectedId ? await getRequestForTenant(supabase, selectedId, TAB) : null);
  const rows: RowItem[] = archived.map((r) => ({
    id: r.id,
    title: r.from_email ?? "(unknown sender)",
    subtitle: r.quote ? r.quote.headline : r.subject ?? "(no subject)",
    status: r.status,
    amount: r.quote?.total ?? undefined,
    flag: r.injection_flag,
    archived: true,
  }));

  return (
    <AppShell
      active="archive"
      userEmail={user.email ?? ""}
      role={role}
      title="Archive"
      subtitle={`${counts.archive} archived request${counts.archive === 1 ? "" : "s"}`}
      counts={counts}
    >
      <RequestList rows={rows} selectedId={selectedId} hrefBase="/archive" page={page.page} older={page.older} newer={page.newer} at={{ after: param(params.after), before: param(params.before) }} />
      {selected ? (
        <ArchiveDetail r={selected} canReview={canReview(role)} />
      ) : (
        <div className="detail empty">Select an archived request.</div>
      )}
    </AppShell>
  );
}
