import { describe, it, expect } from "vitest";
import { canEditSettings, canManageTeam, canReview, readRole, ROLES, type RoleReader } from "./roles.js";

const reader = (data: unknown, error: unknown = null) => {
  const calls: string[] = [];
  const client = {
    from: (t: string) => ({ select: (c: string) => ({ maybeSingle: async () => (calls.push(`${t}.${c}`), { data, error }) }) }),
  } as RoleReader;
  return { client, calls };
};

describe("P3a-1 roles — the caller's own role, for display and for hiding buttons (the database enforces)", () => {
  it("reads the role from the caller's own profile (RLS: one row)", async () => {
    const { client, calls } = reader({ role: "viewer", removed_at: null });
    expect(await readRole(client)).toBe("viewer");
    expect(calls).toEqual(["profiles.role, removed_at"]);
  });
  it("a removed member (0045) has no role — read on every request, so a removal or a role change shows on the next page", async () => {
    expect(await readRole(reader({ role: "owner", removed_at: "2026-11-30T09:00:00Z" }).client)).toBeNull();
  });
  it("no profile, or a value that is not a role, is null; a read error propagates", async () => {
    expect(await readRole(reader(null).client)).toBeNull();
    expect(await readRole(reader({ role: "admin" }).client)).toBeNull();
    await expect(readRole(reader(null, { message: "boom" }).client)).rejects.toMatchObject({ message: "boom" });
  });
  it("reviewers and owners review; only owners edit the settings; nobody without a role does either", () => {
    expect(ROLES.map((r) => [r, canReview(r), canEditSettings(r), canManageTeam(r)])).toEqual([
      ["owner", true, true, true],
      ["reviewer", true, false, false],
      ["viewer", false, false, false],
    ]);
    expect([canReview(null), canEditSettings(null), canManageTeam(null)]).toEqual([false, false, false]);
  });
  it("the roles are the database's enum, in its order", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const sql = readFileSync(join(__dirname, "../../../../supabase/migrations/0040_company_settings_roles.sql"), "utf8");
    expect(sql).toContain(`create type public.tenant_role as enum (${ROLES.map((r) => `'${r}'`).join(", ")})`);
  });
});
