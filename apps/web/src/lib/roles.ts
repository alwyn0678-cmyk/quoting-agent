/**
 * The signed-in user's role in their company (migration 0040: owner | reviewer | viewer), read from their own
 * profile (RLS: a user reads only their own row). The dashboard uses it to show the role and to hide the
 * buttons a role cannot use — it never decides: approve_request, activate_rate_import, reject_rate_import and
 * update_company_settings check the role in the database and refuse anything else (QA403).
 * Structural client type (no supabase-js dependency), like dashboard.ts.
 */

export type Role = "owner" | "reviewer" | "viewer";

export const ROLES: readonly Role[] = ["owner", "reviewer", "viewer"];

export const ROLE_LABEL: Record<Role, string> = { owner: "Owner", reviewer: "Reviewer", viewer: "Viewer" };

/** What each role may do, as the database enforces it (shown in the shell's tooltip and the settings note). */
export const ROLE_SUMMARY: Record<Role, string> = {
  owner: "Manages the team and the company settings, and approves quotes and activates rate imports",
  reviewer: "Approves quotes and activates or rejects rate imports",
  viewer: "Reads everything; cannot approve, activate, reject or change settings",
};

export interface RoleReader {
  from(table: string): { select(columns: string): { maybeSingle(): PromiseLike<{ data: unknown; error: unknown }> } };
}

/**
 * The caller's role; null when they have no profile (no company), were removed from it (0045: removed_at — the database
 * refuses them everything), or the value is not a known role. Read on every request (never cached in the session), so a
 * role change or a removal shows on the member's next page.
 */
export async function readRole(client: RoleReader): Promise<Role | null> {
  const { data, error } = await client.from("profiles").select("role, removed_at").maybeSingle();
  if (error) throw error;
  const row = data as { role?: unknown; removed_at?: unknown } | null;
  if (row?.removed_at !== null && row?.removed_at !== undefined) return null;
  const role = row?.role;
  return typeof role === "string" && (ROLES as readonly string[]).includes(role) ? (role as Role) : null;
}

/** The caller's company name (RLS: a user reads only their own tenant row); null when there is none. */
export async function readTenantName(client: RoleReader): Promise<string | null> {
  const { data, error } = await client.from("tenants").select("name").maybeSingle();
  if (error) throw error;
  const name = (data as { name?: unknown } | null)?.name;
  return typeof name === "string" && name.trim() ? name : null;
}

/** Approve a reply, activate or reject a rate import. */
export function canReview(role: Role | null): boolean {
  return role === "reviewer" || role === "owner";
}

/** Change the company settings. */
export function canEditSettings(role: Role | null): boolean {
  return role === "owner";
}

/** Invite, change roles, remove and restore members (0045: the RPCs refuse anyone else, QA403). */
export function canManageTeam(role: Role | null): boolean {
  return role === "owner";
}
