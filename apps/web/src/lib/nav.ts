/**
 * The sidebar's navigation model: sections of items, each with its route, label, icon and (optionally) the exact
 * count it shows. One list drives the labelled sidebar, the collapsed icon rail and the phone bar, so a later stage
 * adds a page by adding an entry here (Overview as the first item and landing page, Customers, Activity, Team) —
 * no shell markup changes.
 */

export type NavKey = "inbox" | "quotes" | "archive" | "rates" | "usage" | "settings";
export type NavIcon = "inbox" | "doc" | "box" | "grid" | "bars" | "sliders";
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
      { key: "inbox", href: "/", label: "Inbox", icon: "inbox", count: "inbox" },
      { key: "quotes", href: "/quotes", label: "Quotations", icon: "doc", count: "quotes" },
      { key: "archive", href: "/archive", label: "Archive", icon: "box" },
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
    items: [{ key: "settings", href: "/settings", label: "Settings", icon: "sliders" }],
  },
];

/** The count an item shows, or null (no count for it, or nothing to count). */
export function navCount(item: NavItem, counts: Partial<Record<NavCountKey, number>> | undefined): number | null {
  const n = item.count ? counts?.[item.count] : undefined;
  return typeof n === "number" && n > 0 ? n : null;
}

/** Up to two initials for an avatar: "Linkport Forwarders BV" → "LF", "reviewer@quoteagent.local" → "R". */
export function initials(name: string): string {
  const words = name.replace(/@.*$/, "").split(/[\s._-]+/).filter((w) => /^[\p{L}\p{N}]/u.test(w));
  const letters = words.filter((w) => !/^(bv|ltd|gmbh|inc|llc|sa|nv|plc)$/i.test(w)).slice(0, 2).map((w) => w[0]!.toUpperCase());
  return letters.join("").slice(0, name.includes("@") ? 1 : 2) || "?";
}
