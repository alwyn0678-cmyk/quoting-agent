import { createSupabaseServerClient } from "../../../lib/supabase/server";
import { relativeRedirect } from "../../../src/lib/redirect";

export async function POST() {
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut();
  // 303 so the browser follows with GET after the POST; relative, so it stays on this host.
  return relativeRedirect("/login", 303);
}
