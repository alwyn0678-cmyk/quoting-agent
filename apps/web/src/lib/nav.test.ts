import { describe, it, expect } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { NAV, initials, legacyInboxHref, navCount } from "./nav.js";
import { safeNextPath } from "./redirect.js";
import { readTenantName } from "./roles.js";

const APP = join(__dirname, "../../app");

describe("shell — the navigation model", () => {
  const items = NAV.flatMap((s) => s.items);

  it("Overview · Inbox · Quotations · Archive · Customers · Rates · Usage · Team · Activity · Settings, each key and route once, every section non-empty", () => {
    expect(items.map((i) => i.label)).toEqual(["Overview", "Inbox", "Quotations", "Archive", "Customers", "Rates", "Usage", "Team", "Activity", "Settings"]);
    expect(new Set(items.map((i) => i.key)).size).toBe(items.length);
    expect(new Set(items.map((i) => i.href)).size).toBe(items.length);
    expect(NAV.every((s) => s.items.length > 0)).toBe(true);
  });

  it("Overview is the first item and the landing page after sign-in; the inbox is one click away", () => {
    expect(items[0]).toMatchObject({ key: "overview", href: "/", label: "Overview" });
    expect(safeNextPath(null)).toBe("/"); // the magic link carries no next: the callback lands on "/"
    expect(items[1]).toMatchObject({ key: "inbox", href: "/inbox", count: "inbox" });
  });

  it("an inbox link from before the overview (/?sel=…, /?f=…) still opens the inbox, with its query", () => {
    expect(legacyInboxHref({ sel: "0c430000-0000-4000-8000-0000000000a1" })).toBe("/inbox?sel=0c430000-0000-4000-8000-0000000000a1");
    expect(legacyInboxHref({ f: "awaiting", page: "2", after: "2026-01-01T00:00:00Z_x" })).toBe("/inbox?f=awaiting&page=2&after=2026-01-01T00%3A00%3A00Z_x");
    expect(legacyInboxHref({ before: ["a", "b"] })).toBe("/inbox?before=a");
    expect(legacyInboxHref({})).toBeNull();
    expect(legacyInboxHref({ period: "7d" })).toBeNull();
    expect(legacyInboxHref({ period: "7d", other: "x" })).toBeNull();
  });

  it("every route is a real page (no placeholders)", () => {
    for (const i of items) {
      const page = join(APP, i.href === "/" ? "" : i.href.slice(1), "page.tsx");
      expect(existsSync(page), i.href).toBe(true);
    }
  });

  it("Customers sits with the quote desk, after the review screen's three tabs, and keeps no count (its badge would read as work waiting)", () => {
    const desk = NAV.find((s) => s.label === "Quote desk")!.items.map((i) => i.key);
    expect(desk).toEqual(["overview", "inbox", "quotes", "archive", "customers"]);
    expect(items.find((i) => i.key === "customers")).toMatchObject({ href: "/customers", label: "Customers", icon: "users" });
    expect(items.find((i) => i.key === "customers")!.count).toBeUndefined();
  });

  it("Team and Activity sit with Settings under Company (Stage 5), each with its own icon, neither with a count", () => {
    const company = NAV.find((s) => s.label === "Company")!.items;
    expect(company.map((i) => i.key)).toEqual(["team", "activity", "settings"]);
    expect(company.map((i) => i.href)).toEqual(["/team", "/activity", "/settings"]);
    expect(new Set(items.map((i) => i.icon)).size).toBe(items.length);
    expect(company.every((i) => i.count === undefined)).toBe(true);
  });

  it("shows a count only where one is kept, and only when there is something to count", () => {
    const inbox = items.find((i) => i.key === "inbox")!;
    const rates = items.find((i) => i.key === "rates")!;
    expect(navCount(inbox, { inbox: 6 })).toBe(6);
    expect(navCount(inbox, { inbox: 0 })).toBeNull();
    expect(navCount(inbox, undefined)).toBeNull();
    expect(navCount(rates, { inbox: 6 })).toBeNull();
    // Rates counts the imports awaiting a decision (rate_imports_pending, 0042)
    expect(navCount(rates, { rates: 2 })).toBe(2);
    expect(navCount(rates, { rates: 0 })).toBeNull();
  });

  it("avatar initials: a company's first two words (legal suffix dropped), an address's first letter", () => {
    expect(initials("Linkport Forwarders BV")).toBe("LF");
    expect(initials("Acme")).toBe("A");
    expect(initials("reviewer@quoteagent.local")).toBe("R");
    expect(initials("")).toBe("?");
  });

  it("reads the tenant's name through RLS (the caller's own tenant row); none is null", async () => {
    const reader = (data: unknown, error: unknown = null) => ({ from: () => ({ select: () => ({ maybeSingle: async () => ({ data, error }) }) }) });
    expect(await readTenantName(reader({ name: "Linkport Forwarders BV" }))).toBe("Linkport Forwarders BV");
    expect(await readTenantName(reader(null))).toBeNull();
    expect(await readTenantName(reader({ name: 7 }))).toBeNull();
    await expect(readTenantName(reader(null, new Error("x")))).rejects.toThrow("x");
  });
});
