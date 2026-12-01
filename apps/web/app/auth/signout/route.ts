import { createSupabaseServerClient } from "../../../lib/supabase/server";
import { relativeRedirect } from "../../../src/lib/redirect";
import { sameOriginPost } from "../../../src/lib/same-origin";

/** Sign out — only from this site's own pages (another site cannot sign a visitor out: logout CSRF). */
export async function POST(request: Request) {
  if (!sameOriginPost(request.headers)) return new Response("Forbidden", { status: 403 });
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut();
  // 303 so the browser follows with GET after the POST; relative, so it stays on this host.
  return relativeRedirect("/login", 303);
}
