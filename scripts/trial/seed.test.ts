import { describe, it, expect } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createTrialLogin, TENANT, TRIAL_EMAIL, TRIAL_ROLE } from "./seed.js";

/** The auth admin API and the profiles table, as createTrialLogin uses them. */
function fakeDb(existing: boolean) {
  const upserts: unknown[] = [];
  const db = {
    auth: {
      admin: {
        createUser: async () => (existing ? { data: { user: null }, error: { message: "already registered" } } : { data: { user: { id: "u-new" } }, error: null }),
        listUsers: async () => ({ data: { users: [{ id: "u-old", email: TRIAL_EMAIL }] }, error: null }),
        updateUserById: async () => ({ data: {}, error: null }),
      },
    },
    from: (table: string) => ({ upsert: async (row: unknown) => (upserts.push({ table, row }), { error: null }) }),
  };
  return { db: db as unknown as SupabaseClient, upserts };
}

describe("the trial login (P3a-1 review)", () => {
  it("is the seeded tenant's owner, so a tester can open and change Settings", async () => {
    expect(TRIAL_ROLE).toBe("owner");
    const { db, upserts } = fakeDb(false);
    expect(await createTrialLogin(db)).toEqual({ userId: "u-new", role: "owner" });
    expect(upserts).toEqual([{ table: "profiles", row: { user_id: "u-new", tenant_id: TENANT, role: "owner" } }]);
  });
  it("a rerun without a reset reuses the user and still maps it as owner", async () => {
    const { db, upserts } = fakeDb(true);
    expect(await createTrialLogin(db)).toEqual({ userId: "u-old", role: "owner" });
    expect(upserts).toEqual([{ table: "profiles", row: { user_id: "u-old", tenant_id: TENANT, role: "owner" } }]);
  });
});
