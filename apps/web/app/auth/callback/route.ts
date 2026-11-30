import { createSupabaseServerClient } from "../../../lib/supabase/server";
import { relativeRedirect, safeNextPath } from "../../../src/lib/redirect";
import { INVITE_TOKEN } from "../../../src/lib/team";

/**
 * The sign-in landing. Two links arrive here:
 *   - a magic link (PKCE): Supabase redirects with a `code`, exchanged for a session (cookies, via the server client);
 *   - an invitation (dashboard Stage 5): the invite email's link (supabase/templates/invite.html) carries a one-time
 *     `token_hash` with `type=invite`. It is NOT used here — a GET can be a mail scanner's prefetch — but handed to the
 *     accept page (/auth/accept), where the invitee's own press (a same-origin POST) verifies it server-side. Only the
 *     invite type is accepted with a token hash.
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
    return relativeRedirect(INVITE_TOKEN.test(tokenHash) ? `/auth/accept?token_hash=${encodeURIComponent(tokenHash)}` : "/login?error=invite");
  }

  return relativeRedirect("/login?error=auth");
}
