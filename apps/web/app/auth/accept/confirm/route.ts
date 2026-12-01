import { createSupabaseServerClient } from "../../../../lib/supabase/server";
import { relativeRedirect } from "../../../../src/lib/redirect";
import { clearInviteCookie, overTls, readInviteCookie } from "../../../../src/lib/invite-cookie";
import { sameOriginPost } from "../../../../src/lib/same-origin";

/**
 * Accept an invitation (dashboard Stage 5): the invitee pressed Accept on /auth/accept. Only now is the one-time token
 * verified (verifyOtp type "invite", server-side; the session goes into cookies), so a mail scanner's GET of the emailed
 * link never uses it up. The token comes from the httpOnly cookie /auth/callback set — never from the form or a URL —
 * and the cookie is cleared on every answer. Refused (403) unless the POST comes from this site (src/lib/same-origin.ts):
 * another site cannot press Accept for a visitor. A browser already signed in is never switched to the invitee's account
 * — they sign out first. Verifying confirms the invitee's address; the database then binds them to the company and role
 * of THIS link's invitation (0045's trigger) — nothing here decides either. Success never lands straight in the app: it
 * lands on /auth/accept/done, which says whose account this now is, in which company and role, with an immediate
 * "This isn't me — sign out" (a link planted by someone else — login CSRF via the cookie — is seen and undone at once).
 */
export async function POST(request: Request) {
  if (!sameOriginPost(request.headers)) return new Response("Forbidden", { status: 403 });

  const done = (path: string) => {
    const r = relativeRedirect(path, 303);
    r.headers.set("Set-Cookie", clearInviteCookie(overTls(request)));
    r.headers.set("Cache-Control", "no-store");
    return r;
  };
  const tokenHash = readInviteCookie(request.headers.get("cookie"));
  if (!tokenHash) return done("/login?error=invite");

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user) return done("/auth/accept?signed_in=1");

  const { error } = await supabase.auth.verifyOtp({ type: "invite", token_hash: tokenHash });
  return done(error ? "/login?error=invite" : "/auth/accept/done");
}
