import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "../../../lib/supabase/server";
import { customerHref, pageParam, readCustomer, type CustomerPage } from "../../../src/lib/customers";
import { navCountsForTenant } from "../../../src/lib/dashboard";
import { readRole } from "../../../src/lib/roles";
import { AppShell } from "../../components/AppShell";
import { CustomerOverview, CustomersState, History } from "../../components/customers/CustomerParts";

export const dynamic = "force-dynamic";

type Params = { page?: string | string[] };

/**
 * A customer's page (dashboard Stage 4): who they are as their mail shows it, what they ask for, and their history — each
 * request opening on the review screen. Read from customer_detail (migration 0044: the caller's company, any role; a key
 * the company has no request under reads as missing, as one of another company's does).
 */
export default async function CustomerDetailPage({ params, searchParams }: { params: Promise<{ key: string }>; searchParams: Promise<Params> }) {
  const [{ key }, sp] = await Promise.all([params, searchParams]);
  const page = pageParam(sp.page);
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const [counts, role] = await Promise.all([navCountsForTenant(supabase), readRole(supabase)]);
  let c: CustomerPage | null = null;
  let failed = false;
  try {
    c = await readCustomer(supabase, key, page);
  } catch (e) {
    failed = true;
    console.error("customers: customer_detail could not be read", e);
  }
  const crumb = { href: "/customers", label: "Customers" };
  if (!c) {
    return (
      <AppShell active="customers" userEmail={user.email ?? ""} role={role} title="Customer" crumb={crumb} counts={counts}>
        <div className="cu">
          <CustomersState kind={failed ? "error" : "missing"} retry={customerHref(/^[0-9a-f]{32}$/.test(key) ? key : "", page)} />
        </div>
      </AppShell>
    );
  }
  const who = c.customer;
  const subtitle = who.name ? `${who.address} · ${who.domain}` : who.domain;
  return (
    <AppShell active="customers" userEmail={user.email ?? ""} role={role} title={who.name ?? who.address} subtitle={subtitle} crumb={crumb} counts={counts}>
      <div className="cu">
        <CustomerOverview page={c} now={new Date()} />
        <History page={c} now={new Date()} />
      </div>
    </AppShell>
  );
}
