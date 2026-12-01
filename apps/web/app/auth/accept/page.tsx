import Link from "next/link";
import { cookies } from "next/headers";
import { createSupabaseServerClient } from "../../../lib/supabase/server";
import { INVITE_TOKEN } from "../../../src/lib/team";
import { INVITE_COOKIE } from "../../../src/lib/invite-cookie";
import { Icon, Logo } from "../../components/Icon";

export const dynamic = "force-dynamic";

type Params = { signed_in?: string | string[] };
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * The invitation's landing (dashboard Stage 5): /auth/callback brings the invitee here with the emailed link's token in a
 * short-lived httpOnly cookie (this URL carries none), and nothing is used up until they press Accept — a same-origin POST
 * to /auth/accept/confirm verifies the token from that cookie. A browser already signed in is asked to sign out first (it
 * is never switched to another account silently).
 */
export default async function AcceptPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const tokenHash = (await cookies()).get(INVITE_COOKIE)?.value ?? "";
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const signedIn = user !== null || first(params.signed_in) === "1";

  return (
    <main className="state-page">
      <div className="state accept">
        <span className="accept-mark" aria-hidden>
          <Logo size={34} />
        </span>
        {signedIn ? (
          <>
            <h1 className="state-title">Sign out first</h1>
            <p>
              This browser is signed in{user?.email ? <> as <b>{user.email}</b></> : null}. To accept an invitation for another address, sign out,
              then open the link in the email again.
            </p>
            <div className="state-acts">
              <form action="/auth/signout" method="post">
                <button type="submit" className="btn primary">
                  <Icon name="signout" size={14} />
                  Sign out
                </button>
              </form>
              <Link className="btn" href="/">
                Stay signed in
              </Link>
            </div>
          </>
        ) : INVITE_TOKEN.test(tokenHash) ? (
          <>
            <h1 className="state-title">Join your team on QuoteAgent</h1>
            <p>You were invited to your company&apos;s quote desk. Accept to sign in — your company and role come from the invitation.</p>
            <form action="/auth/accept/confirm" method="post" className="state-acts">
              <button type="submit" className="btn primary">
                <Icon name="check" size={14} />
                Accept the invitation
              </button>
            </form>
            <p className="accept-note">The link works once. If you did not expect an invitation, close this page: nothing happens.</p>
          </>
        ) : (
          <>
            <h1 className="state-title">This invitation link is incomplete</h1>
            <p>Open the link from the invitation email again, or ask whoever invited you to resend it.</p>
            <div className="state-acts">
              <Link className="btn" href="/login">
                Go to sign in
              </Link>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
