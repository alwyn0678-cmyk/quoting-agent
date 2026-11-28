import Link from "next/link";
import { cookies } from "next/headers";
import { FLASH_COOKIE } from "../../src/lib/flash";
import { ROLE_LABEL, ROLE_SUMMARY, type Role } from "../../src/lib/roles";
import { FlashNote } from "./FlashNote";
import type { ReactNode } from "react";
import { LiveRefresh } from "./LiveRefresh";

export type Tab = "inbox" | "quotes" | "archive" | "rates" | "usage" | "settings";
const NAV: { tab: Tab; href: string; label: string }[] = [
  { tab: "inbox", href: "/", label: "Inbox" },
  { tab: "quotes", href: "/quotes", label: "Quotations" },
  { tab: "archive", href: "/archive", label: "Archive" },
  { tab: "rates", href: "/rates", label: "Rates" },
  { tab: "usage", href: "/usage", label: "Usage" },
  { tab: "settings", href: "/settings", label: "Settings" },
];

export async function AppShell({
  active,
  userEmail,
  role,
  title,
  subtitle,
  counts,
  children,
}: {
  active: Tab;
  userEmail: string;
  /** The signed-in user's role (migration 0040), shown under their address; null = no company role. */
  role: Role | null;
  title: string;
  subtitle?: string;
  counts?: Partial<Record<Tab, number>>;
  children: ReactNode;
}) {
  const flash = (await cookies()).get(FLASH_COOKIE)?.value ?? null;
  return (
    <div className="shell">
      <LiveRefresh />
      <aside className="sidebar">
        <div className="brand">
          <div className="anchor" aria-hidden>
            ⚓
          </div>
          <div className="word">
            Linkport<span>Forwarders</span>
          </div>
        </div>
        <nav className="nav">
          <div className="lbl">Quote desk</div>
          {NAV.map((n) => {
            const c = counts?.[n.tab];
            return (
              <Link key={n.tab} href={n.href} className={n.tab === active ? "on" : ""}>
                <span>{n.label}</span>
                {c ? <span className="pip">{c}</span> : null}
              </Link>
            );
          })}
        </nav>
        <div className="who">
          <div className="live">
            <span className="dot" aria-hidden /> Agent online
          </div>
          <span className="email">{userEmail}</span>
          <span className={`rolechip ${role ?? "none"}`} title={role ? ROLE_SUMMARY[role] : "No role in this company"}>
            {role ? ROLE_LABEL[role] : "No role"}
          </span>
          <form action="/auth/signout" method="post">
            <button type="submit">Sign out</button>
          </form>
        </div>
      </aside>
      <main className="main">
        <header className="top">
          <div>
            <h1>{title}</h1>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
        </header>
        {/* its own row above the pane: inside the flex-row pane it became a column beside the content */}
        {flash ? <FlashNote message={flash} /> : null}
        <div className="pane">{children}</div>
      </main>
    </div>
  );
}
