import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "../lib/supabase/server";
import {
  listRequestsForTenant,
  getRequestForTenant,
  navCountsForTenant,
  pageIndex,
  param,
  pageSummary,
} from "../src/lib/dashboard";
import { canReview, readRole } from "../src/lib/roles";
import { AppShell } from "./components/AppShell";
import { RequestList, type RowItem } from "./components/RequestList";
import { EmailDetail } from "./components/EmailDetail";

export const dynamic = "force-dynamic";

export default async function InboxPage({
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

  // One page of active requests (archived rows are excluded in the query) + exact sidebar counts.
  const [page, counts, role] = await Promise.all([
    listRequestsForTenant(supabase, { page: pageIndex(params.page), after: param(params.after), before: param(params.before) }),
    navCountsForTenant(supabase),
    readRole(supabase),
  ]);
  const requests = page.views;
  const selected =
    requests.find((r) => r.id === selectedId) ?? (selectedId ? await getRequestForTenant(supabase, selectedId) : null);
  const rows: RowItem[] = requests.map((r) => ({
    id: r.id,
    title: r.from_email ?? "(unknown sender)",
    subtitle: r.subject ?? "(no subject)",
    status: r.status,
    flag: r.injection_flag,
  }));

  return (
    <AppShell
      active="inbox"
      userEmail={user.email ?? ""}
      role={role}
      title="Inbox"
      subtitle={`${pageSummary(page, "active request")} · ${counts.quotes} awaiting review`}
      counts={counts}
    >
      <RequestList rows={rows} selectedId={selectedId} hrefBase="/" page={page.page} older={page.older} newer={page.newer} at={{ after: param(params.after), before: param(params.before) }} />
      {selected ? (
        <EmailDetail r={selected} canReview={canReview(role)} />
      ) : (
        <div className="detail empty">Select a request to view the email.</div>
      )}
    </AppShell>
  );
}
