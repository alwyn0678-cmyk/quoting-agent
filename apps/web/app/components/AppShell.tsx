import Link from "next/link";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { agentActivity, readLastRunAt, type AgentActivity } from "../../src/lib/agent";
import { alertItems, readAlerts, type AlertItem } from "../../src/lib/alerts";
import { FLASH_COOKIE } from "../../src/lib/flash";
import { countPendingImports } from "../../src/lib/rates";
import { NAV, initials, navCount, type NavCountKey, type NavKey } from "../../src/lib/nav";
import { ROLE_LABEL, ROLE_SUMMARY, readTenantName, type Role } from "../../src/lib/roles";
import { createSupabaseServerClient } from "../../lib/supabase/server";
import { CommandPalette } from "./CommandPalette";
import { FlashNote } from "./FlashNote";
import { Icon, Logo } from "./Icon";
import { LiveCenter } from "./LiveCenter";
import { RailToggle, ThemeSwitch } from "./ShellControls";
import { UnsavedLinkGuard } from "./UnsavedGuard";

export type Tab = NavKey;

/** What the role may do, in the few words under the user's address (the tooltip has the full sentence). */
const ROLE_SHORT: Record<Role, string> = { owner: "can approve and edit settings", reviewer: "can approve", viewer: "read-only" };

/**
 * The app shell: a labelled sidebar (collapsible to an icon rail, remembered per browser), the tenant, the
 * search entry point, the navigation with counts (src/lib/nav.ts — one model for sidebar, rail and phone bar), the
 * agent's last recorded run (src/lib/agent.ts — never a claim that it is "online"), the theme switch and the signed-in
 * user with their role. `variant="review"` hands the whole content
 * area to the review screen (it renders its own list header); "page" gives a page title and a padded pane.
 */
export async function AppShell({
  active,
  userEmail,
  role,
  title,
  subtitle,
  crumb,
  counts,
  variant = "page",
  detail = false,
  live = "instant",
  children,
}: {
  active: Tab;
  userEmail: string;
  /** The signed-in user's role (migration 0040); null = no company role. */
  role: Role | null;
  title: string;
  subtitle?: string;
  /** A way back above the title (a customer's page → Customers). */
  crumb?: { href: string; label: string };
  counts?: Partial<Record<NavCountKey, number>>;
  variant?: "page" | "review";
  /** The review screen has a request open (phones show the detail, not the list). */
  detail?: boolean;
  /** How often the page re-renders on its own (src/lib/live.ts): "calm" for the Overview's aggregates. The live centre
   *  (the bell: Realtime, notifications, alerts) lives in the sidebar's head on every page. */
  live?: "instant" | "calm";
  children: ReactNode;
}) {
  const flash = (await cookies()).get(FLASH_COOKIE)?.value ?? null;
  const supabase = await createSupabaseServerClient();
  const [tenant, activity, pendingImports, alerts] = await Promise.all([
    readTenantName(supabase).catch((e: unknown) => (console.error("shell: could not read the tenant name", e), null)),
    readLastRunAt(supabase).then(
      (at): AgentActivity => agentActivity(at, new Date()),
      (e: unknown): AgentActivity => (console.error("shell: could not read the agent's last run", e), { label: "Agent activity unavailable", tone: "none", title: "The agent's last run could not be read." }),
    ),
    // rate imports awaiting a decision (rate_imports_pending, 0042) — no count when it cannot be read
    countPendingImports(supabase),
    // the bell's alerts (dashboard_alerts, 0045): none for an account without a company role; null when unreadable
    role
      ? readAlerts(supabase).then(alertItems, (e: unknown): AlertItem[] | null => (console.error("shell: could not read the alerts", e), null))
      : Promise.resolve([] as AlertItem[]),
  ]);
  const allCounts: Partial<Record<NavCountKey, number>> = { ...counts, ...(pendingImports === null ? {} : { rates: pendingImports }) };
  const roleLine = role ? `${ROLE_LABEL[role]} · ${ROLE_SHORT[role]}` : "No company role";

  return (
    <div className={`app app-${variant}`} data-detail={detail ? "" : undefined}>
      <UnsavedLinkGuard />
      <a className="skip" href="#content">
        Skip to content
      </a>
      <aside className="side" aria-label="Sidebar">
        <div className="side-head">
          <Link href="/" className="brand" aria-label="QuoteAgent — Overview">
            <Logo size={26} />
            <span className="brand-word">QuoteAgent</span>
          </Link>
          <LiveCenter mode={live} alerts={alerts} />
          <RailToggle />
        </div>
        {tenant ? (
          <div className="tenant" title={tenant}>
            <span className="tenant-av" aria-hidden>
              {initials(tenant)}
            </span>
            <span className="tenant-txt">
              <b>{tenant}</b>
              <small>Your company</small>
            </span>
          </div>
        ) : null}
        <CommandPalette />
        <nav className="nav" aria-label="Main">
          {NAV.map((section) => (
            <div className="nav-sec" key={section.label}>
              <div className="nav-lbl">{section.label}</div>
              <ul>
                {section.items.map((item) => {
                  const n = navCount(item, allCounts);
                  const on = item.key === active;
                  return (
                    <li key={item.key}>
                      <Link href={item.href} className={`nav-a${on ? " on" : ""}`} aria-current={on ? "page" : undefined} title={item.label}>
                        <Icon name={item.icon} size={17} />
                        <span className="nav-t">{item.label}</span>
                        {n !== null ? (
                          <span className="nav-ct num" aria-label={`${n} ${item.key === "quotes" ? "awaiting review" : item.key === "rates" ? "awaiting a decision" : "open"}`}>
                            {n}
                          </span>
                        ) : null}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>
        <div className="side-foot">
          <div className="agent" title={activity.title}>
            <span className={`live-dot ${activity.tone}`} aria-hidden />
            <span className="agent-t">{activity.label}</span>
          </div>
          <ThemeSwitch />
          <div className="me">
            <span className="me-av" aria-hidden title={`${userEmail} · ${roleLine}`}>
              {initials(userEmail)}
            </span>
            <span className="me-t">
              <b className="me-email">{userEmail}</b>
              <small className={`me-role ${role ?? "none"}`} title={role ? ROLE_SUMMARY[role] : "No role in this company"}>
                {roleLine}
              </small>
            </span>
            <form action="/auth/signout" method="post" className="signout">
              <button type="submit" className="icon-btn" aria-label="Sign out" title="Sign out">
                <Icon name="signout" size={16} />
              </button>
            </form>
          </div>
        </div>
      </aside>
      <div className="app-main" id="content">
        {variant === "page" ? (
          <header className="page-head">
            {crumb ? (
              <Link href={crumb.href} className="page-crumb">
                <Icon name="left" size={14} />
                {crumb.label}
              </Link>
            ) : null}
            <h1 className="page-title">{title}</h1>
            {subtitle ? <p className="page-sub">{subtitle}</p> : null}
          </header>
        ) : null}
        {flash ? <FlashNote message={flash} /> : null}
        {variant === "page" ? <div className="pane">{children}</div> : children}
      </div>
    </div>
  );
}
