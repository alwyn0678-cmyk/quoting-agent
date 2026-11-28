import { createSupabaseServerClient } from "../../../lib/supabase/server";
import { relativeRedirect, safeNextPath } from "../../../src/lib/redirect";

/**
 * Magic-link landing (PKCE). Supabase redirects here with a `code`; we exchange it for a
 * session (cookies written via the server client) and forward to the dashboard. On failure
 * (expired/used link) we bounce back to /login with a flag. Redirects are relative, so the
 * browser stays on the host its session cookie is for (src/lib/redirect.ts).
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get("code");
  // Only same-origin RELATIVE paths ("/", "/usage", …) — never "//evil", "/\evil", "@evil" or an
  // absolute URL, which would be an open redirect (codex Gate-4 P2).
  const next = safeNextPath(searchParams.get("next"));

  if (code) {
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      return relativeRedirect(next);
    }
  }

  return relativeRedirect("/login?error=auth");
}
