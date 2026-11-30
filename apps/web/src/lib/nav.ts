/**
 * The sidebar's navigation model: sections of items, each with its route, label, icon and (optionally) the exact
 * count it shows. One list drives the labelled sidebar, the collapsed icon rail, the phone bar and the ⌘K palette's Go to
 * commands, so a later stage adds a page by adding an entry here (Activity, Team) — no shell markup changes. Overview (Stage 3) is the
 * first item and the landing page after sign-in ("/"); the inbox is one click away at /inbox.
 */

export type NavKey = "overview" | "inbox" | "quotes" | "archive" | "customers" | "rates" | "usage" | "team" | "activity" | "settings";
export type NavIcon = "home" | "inbox" | "doc" | "box" | "users" | "grid" | "bars" | "team" | "pulse" | "sliders";
/** Counts the shell can show (dashboard.ts NavCounts; rates: imports awaiting a decision, rate_imports_pending 0042). */
export type NavCountKey = "inbox" | "quotes" | "archive" | "rates";

export interface NavItem {
  key: NavKey;
  href: string;
  label: string;
  icon: NavIcon;
  count?: NavCountKey;
}

export interface NavSection {
  label: string;
  items: NavItem[];
}

export const NAV: readonly NavSection[] = [
  {
    label: "Quote desk",
    items: [
      { key: "overview", href: "/", label: "Overview", icon: "home" },
      { key: "inbox", href: "/inbox", label: "Inbox", icon: "inbox", count: "inbox" },
      { key: "quotes", href: "/quotes", label: "Quotations", icon: "doc", count: "quotes" },
      { key: "archive", href: "/archive", label: "Archive", icon: "box" },
      // Stage 4: every sender and their history. No count: the shell's counts are work waiting, and a customer total is not.
      { key: "customers", href: "/customers", label: "Customers", icon: "users" },
    ],
  },
  {
    label: "Pricing",
    items: [
      { key: "rates", href: "/rates", label: "Rates", icon: "grid", count: "rates" },
      { key: "usage", href: "/usage", label: "Usage", icon: "bars" },
    ],
  },
  {
    label: "Company",
    items: [
      // Stage 5: the members and their roles (owners manage them), and the timeline of who did what. No counts.
      { key: "team", href: "/team", label: "Team", icon: "team" },
      { key: "activity", href: "/activity", label: "Activity", icon: "pulse" },
      { key: "settings", href: "/settings", label: "Settings", icon: "sliders" },
    ],
  },
];

/** The count an item shows, or null (no count for it, or nothing to count). */
export function navCount(item: NavItem, counts: Partial<Record<NavCountKey, number>> | undefined): number | null {
  const n = item.count ? counts?.[item.count] : undefined;
  return typeof n === "number" && n > 0 ? n : null;
}

/** The review list's query keys: an inbox link from before the overview took "/" ("/?sel=…") still opens the inbox. */
const INBOX_KEYS = ["sel", "f", "page", "after", "before"] as const;

/** "/inbox?…" for a "/" request that carries the inbox's query (its known keys only, first value of each); else null. */
export function legacyInboxHref(params: Record<string, string | string[] | undefined>): string | null {
  const q = new URLSearchParams();
  for (const k of INBOX_KEYS) {
    const v = params[k];
    const s = Array.isArray(v) ? v[0] : v;
    if (typeof s === "string") q.set(k, s);
  }
  const qs = q.toString();
  return qs ? `/inbox?${qs}` : null;
}

/** Up to two initials for an avatar: "Linkport Forwarders BV" → "LF", "reviewer@quoteagent.local" → "R". */
export function initials(name: string): string {
  const words = name.replace(/@.*$/, "").split(/[\s._-]+/).filter((w) => /^[\p{L}\p{N}]/u.test(w));
  const letters = words.filter((w) => !/^(bv|ltd|gmbh|inc|llc|sa|nv|plc)$/i.test(w)).slice(0, 2).map((w) => w[0]!.toUpperCase());
  return letters.join("").slice(0, name.includes("@") ? 1 : 2) || "?";
}
