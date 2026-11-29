import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "../../lib/supabase/server";
import { customersHref, pageParam, readCustomers, type CustomerList } from "../../src/lib/customers";
import { navCountsForTenant } from "../../src/lib/dashboard";
import { readRole } from "../../src/lib/roles";
import { AppShell } from "../components/AppShell";
import { Icon } from "../components/Icon";
import { CustomersState, CustomersTable, HowCounted } from "../components/customers/CustomerParts";

export const dynamic = "force-dynamic";

type Params = { page?: string | string[] };

/**
 * Customers (dashboard Stage 4): every sender of a quote request, by email address, the most recent contact first —
 * read from customer_list (migration 0044: the caller's company, any role, derived from the stored requests only).
 */
export default async function CustomersPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const page = pageParam(params.page);
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const [counts, role] = await Promise.all([navCountsForTenant(supabase), readRole(supabase)]);
  let list: CustomerList | null = null;
  try {
    list = await readCustomers(supabase, page);
  } catch (e) {
    console.error("customers: customer_list could not be read", e);
  }
  const subtitle = list
    ? list.total === 0
      ? "Everyone who asks for a quote appears here, by email address"
      : `${list.total.toLocaleString("en-US")} ${list.total === 1 ? "customer" : "customers"} by email address · the most recent contact first`
    : "Everyone who asked for a quote, by email address";

  return (
    <AppShell active="customers" userEmail={user.email ?? ""} role={role} title="Customers" subtitle={subtitle} counts={counts}>
      <div className="cu">
        {!list ? (
          <CustomersState kind="error" retry={customersHref(page)} />
        ) : list.total === 0 ? (
          <>
            <div className="state">
              <span className="state-ic" aria-hidden>
                <Icon name="users" size={20} />
              </span>
              <h2 className="state-title">No customers yet</h2>
              <p>A sender appears here with their first quote request: their requests, quotes, lanes and the language their replies were drafted in.</p>
            </div>
            <HowCounted unreadable={list.unreadable} />
          </>
        ) : list.items.length === 0 ? (
          <CustomersState kind="missing" retry={customersHref(0)} />
        ) : (
          <>
            <CustomersTable list={list} now={new Date()} />
            <HowCounted unreadable={list.unreadable} />
          </>
        )}
      </div>
    </AppShell>
  );
}
