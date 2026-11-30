import { createSupabaseServerClient } from "../../../../lib/supabase/server";
import { relativeRedirect } from "../../../../src/lib/redirect";
import { INVITE_TOKEN } from "../../../../src/lib/team";

/**
 * Accept an invitation (dashboard Stage 5): the invitee pressed Accept on /auth/accept. Only now is the one-time token
 * verified (verifyOtp type "invite", server-side; the session goes into cookies), so a mail scanner's GET of the emailed
 * link never uses it up. Refused (403) unless the POST comes from this site (Origin = the request's host): another site
 * cannot sign a visitor into an account of its choosing (login CSRF). A browser already signed in is never switched to the
 * invitee's account — they sign out first. Verifying confirms the invitee's address; the database then binds them to the
 * company and role of their invitation (0045's trigger) — nothing here decides either.
 */
export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  let sameSite = false;
  try {
    sameSite = origin !== null && host !== null && new URL(origin).host === host;
  } catch {
    sameSite = false;
  }
  if (!sameSite) return new Response("Forbidden", { status: 403 });

  const form = await request.formData();
  const tokenHash = String(form.get("token_hash") ?? "");
  if (!INVITE_TOKEN.test(tokenHash)) return relativeRedirect("/login?error=invite", 303);

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user) return relativeRedirect("/auth/accept?signed_in=1", 303);

  const { error } = await supabase.auth.verifyOtp({ type: "invite", token_hash: tokenHash });
  return relativeRedirect(error ? "/login?error=invite" : "/", 303);
}
