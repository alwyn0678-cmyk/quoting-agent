/**
 * The invite link's one-time token between the emailed link and the invitee's Accept (dashboard Stage 5). /auth/callback
 * moves the token out of the URL into this cookie — httpOnly (no script reads it), SameSite=Lax, scoped to /auth/accept,
 * ten minutes — and redirects to /auth/accept, whose URL carries no token (so no history entry, Referer or log line
 * does). /auth/accept/confirm reads it from here only, and clears it on every answer.
 */
import { INVITE_TOKEN } from "./team";

export const INVITE_COOKIE = "qa_invite";
export const INVITE_COOKIE_PATH = "/auth/accept";
export const INVITE_COOKIE_SECONDS = 600;

const attrs = (lifetime: string, secure: boolean) => `Path=${INVITE_COOKIE_PATH}; ${lifetime}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;

/** Set-Cookie holding a token hash (the caller checked its shape). */
export function inviteCookie(token: string, secure: boolean): string {
  return `${INVITE_COOKIE}=${token}; ${attrs(`Max-Age=${INVITE_COOKIE_SECONDS}`, secure)}`;
}

/** Set-Cookie that deletes it. A past Expires as well as Max-Age=0: when the session client sets its cookies in the same
 *  response, Next re-serializes this header and drops Max-Age=0 (observed), which would leave an empty session cookie. */
export function clearInviteCookie(secure: boolean): string {
  return `${INVITE_COOKIE}=; ${attrs("Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT", secure)}`;
}

/** The token from a Cookie header, when it is a token hash by shape; null otherwise. */
export function readInviteCookie(header: string | null): string | null {
  for (const part of (header ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === INVITE_COOKIE) {
      const v = part.slice(at + 1).trim();
      return INVITE_TOKEN.test(v) ? v : null;
    }
  }
  return null;
}

/** Whether the browser reached us over TLS (directly, or as the proxy in front reports it): the cookie is then Secure. */
export function overTls(request: Request): boolean {
  return new URL(request.url).protocol === "https:" || request.headers.get("x-forwarded-proto") === "https";
}
