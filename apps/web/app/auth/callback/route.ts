import { createSupabaseServerClient } from "../../../lib/supabase/server";
import { relativeRedirect, safeNextPath } from "../../../src/lib/redirect";

/**
 * The sign-in landing. Two links arrive here:
 *   - a magic link (PKCE): Supabase redirects with a `code`, exchanged for a session (cookies, via the server client);
 *   - an invitation (dashboard Stage 5): the invite email's link (supabase/templates/invite.html) carries a one-time
 *     `token_hash` with `type=invite`, verified here, server-side (verifyOtp) — the session goes into cookies and no access
 *     token ever travels in a URL. Verifying confirms the invitee's address; the database then binds them to the company
 *     and role of their invitation (0045's trigger) — nothing here or in the link decides either. Only the invite type is
 *     accepted with a token hash.
 * On failure (an expired or used link) we bounce back to /login with a flag. Redirects are relative, so the browser stays
 * on the host its session cookie is for (src/lib/redirect.ts).
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  // Only same-origin RELATIVE paths ("/", "/usage", …) — never "//evil", "/\evil", "@evil" or an
  // absolute URL, which would be an open redirect (codex Gate-4 P2).
  const next = safeNextPath(searchParams.get("next"));

  if (code) {
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      return relativeRedirect(next);
    }
  } else if (tokenHash && searchParams.get("type") === "invite") {
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.verifyOtp({ type: "invite", token_hash: tokenHash });
    return relativeRedirect(error ? "/login?error=invite" : next);
  }

  return relativeRedirect("/login?error=auth");
}
