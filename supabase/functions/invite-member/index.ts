/**
 * invite-member's entry point: the real clients behind handler.ts (see there for the order and the security argument).
 * Every key is the platform's own, provided to every Edge Function — no secret is added:
 *   SUPABASE_URL, SUPABASE_ANON_KEY (the caller's client, which carries the caller's JWT) and SUPABASE_SERVICE_ROLE_KEY
 *   (Auth's admin invite, used only after the database accepted the owner's call). The new-style dictionaries
 *   (SUPABASE_PUBLISHABLE_KEYS / SUPABASE_SECRET_KEYS, key "default") are read when the legacy keys are absent.
 * Deploy: docs/setup/dashboard-stage5-deploy.md.
 */
import { createClient } from "npm:@supabase/supabase-js@2.106.2";
import { handler, type UserClient } from "./handler.ts";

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

Deno.serve(
  handler({
    configured: Boolean(url && anonKey && serviceKey),
    userClient(jwt: string): UserClient {
      // the caller's own client: every request carries their JWT, so the RPC runs as them (auth.uid(), RLS)
      const client = createClient(url, anonKey!, { auth: noSession, global: { headers: { Authorization: `Bearer ${jwt}` } } });
      return {
        async getUser(token) {
          const { data, error } = await client.auth.getUser(token);
          return error || !data.user ? null : { id: data.user.id };
        },
        async rpc(name, args) {
          const { data, error } = await client.rpc(name, args);
          return { data, error: error ? { code: error.code, hint: error.hint, message: error.message } : null };
        },
      };
    },
    async invite(email, data) {
      // the service role exists only here, and is used only for this one call
      const admin = createClient(url, serviceKey!, { auth: noSession });
      const { error } = await admin.auth.admin.inviteUserByEmail(email, { data });
      return { error: error ? { code: (error as { code?: string }).code, status: error.status, message: error.message } : null };
    },
    log(event, detail) {
      console.error(event, JSON.stringify(detail));
    },
  }),
);
