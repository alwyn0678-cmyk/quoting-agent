/**
 * invite-member's entry point: the real clients behind handler.ts (see there for the order and the security argument).
 * Every key is the platform's own, provided to every Edge Function — no secret is added:
 *   SUPABASE_URL, SUPABASE_ANON_KEY (Auth's check of the caller's token) and SUPABASE_SERVICE_ROLE_KEY (the invitation
 *   RPCs, which only the service role may call, with the uid Auth confirmed; and Auth's admin invite). The new-style
 *   dictionaries (SUPABASE_PUBLISHABLE_KEYS / SUPABASE_SECRET_KEYS, key "default") are read when the legacy keys are absent.
 * Dependencies are pinned by deno.lock (CI runs with --frozen). Deploy: docs/setup/dashboard-stage5-deploy.md.
 */
import { createClient } from "npm:@supabase/supabase-js@2.106.2";
import { handler } from "./handler.ts";

function platformKey(legacy: string, dictionary: string): string | null {
  const v = Deno.env.get(legacy);
  if (v) return v;
  try {
    const d = JSON.parse(Deno.env.get(dictionary) ?? "{}") as Record<string, unknown>;
    return typeof d.default === "string" && d.default ? d.default : null;
  } catch {
    return null;
  }
}

const url = Deno.env.get("SUPABASE_URL") ?? "";
const anonKey = platformKey("SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEYS");
const serviceKey = platformKey("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEYS");
const noSession = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false };
const configured = Boolean(url && anonKey && serviceKey);
// the service role exists only inside this function
const admin = configured ? createClient(url, serviceKey!, { auth: noSession }) : null;

Deno.serve(
  handler({
    configured,
    async getUser(jwt) {
      const client = createClient(url, anonKey!, { auth: noSession });
      const { data, error } = await client.auth.getUser(jwt);
      return error || !data.user ? null : { id: data.user.id };
    },
    async rpc(name, args) {
      const { data, error } = await admin!.rpc(name, args);
      return { data, error: error ? { code: error.code, hint: error.hint, message: error.message } : null };
    },
    async setDisplay(userId, data) {
      const { error } = await admin!.auth.admin.updateUserById(userId, { user_metadata: data });
      return { error: error ? { message: error.message } : null };
    },
    async invite(email, data) {
      const { data: res, error } = await admin!.auth.admin.inviteUserByEmail(email, { data });
      if (error) return { user: null, error: { code: (error as { code?: string }).code, status: error.status, message: error.message } };
      return { user: res.user ? { id: res.user.id, invited_at: res.user.invited_at ?? null } : null, error: null };
    },
    log(event, detail) {
      console.error(event, JSON.stringify(detail));
    },
  }),
);
