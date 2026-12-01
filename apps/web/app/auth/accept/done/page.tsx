import Link from "next/link";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "../../../../lib/supabase/server";
import { ROLE_LABEL, readRole, readTenantName, type Role } from "../../../../src/lib/roles";
import { Icon, Logo } from "../../../components/Icon";

export const dynamic = "force-dynamic";

/**
 * After Accept (dashboard Stage 5): never straight into the app. The invitee sees whose account this browser is now signed
 * in to, in which company and with which role, and can undo it at once — so a link someone else planted (login CSRF: their
 * invite link opened in this browser) is seen before any work is done in their account. "This isn't me — sign out" is a
 * same-origin POST to /auth/signout (immediate).
 */
export default async function AcceptedPage() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  let role: Role | null = null;
  let company: string | null = null;
  try {
    [role, company] = await Promise.all([readRole(supabase), readTenantName(supabase)]);
  } catch {
    role = null;
    company = null;
  }

  return (
    <main className="state-page">
      <div className="state accept" role="status">
        <span className="accept-mark" aria-hidden>
          <Logo size={34} />
        </span>
        <h1 className="state-title">Is this you?</h1>
        {role && company ? (
          <p>
            You&apos;re signed in as <b>{user.email}</b> and joined <b>{company}</b> as <b>{ROLE_LABEL[role]}</b>.
          </p>
        ) : (
          <p>
            You&apos;re signed in as <b>{user.email}</b>, but this invitation did not add you to a company. Ask whoever invited
            you to send it again.
          </p>
        )}
        <div className="state-acts">
          {role && company ? (
            <Link className="btn primary" href="/">
              <Icon name="check" size={14} />
              Continue
            </Link>
          ) : null}
          <form action="/auth/signout" method="post">
            <button type="submit" className="btn">
              <Icon name="signout" size={14} />
              This isn&apos;t me — sign out
            </button>
          </form>
        </div>
        <p className="accept-note">If you did not open an invitation just now, sign out: someone may have sent you their link.</p>
      </div>
    </main>
  );
}
