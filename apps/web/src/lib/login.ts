/**
 * The sign-in page's outcome (magic link, invite-only: shouldCreateUser false). It never tells whether an address has
 * an account: the auth server answers an unknown address with "signups not allowed", and only an existing account can
 * hit the per-address or email rate limit — so all of those read exactly like a sent link, with copy that is true in
 * every one of them. A failure that does not depend on the address (network, server) is an honest error. The server's
 * own text is never shown.
 */

/** A shape check before sending; whether the address has an account is never revealed. */
export function isPlausibleEmail(raw: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw.trim());
}

/** The sent state's words — conditional, so they hold for an unknown address and a rate-limited one alike. */
export const SENT_COPY = {
  lead: "If this address has an account, a sign-in link is on its way.",
  hint: "Links are sent at most once a minute. Nothing after a few minutes? Look in spam, or try again in a few minutes.",
} as const;

const SAME_AS_SENT = [/signups? not allowed/i, /only request this after/i, /rate limit/i, /too many/i];

export function signInOutcome(errorMessage: string | null): "sent" | { error: string } {
  if (errorMessage === null) return "sent";
  if (SAME_AS_SENT.some((re) => re.test(errorMessage))) return "sent";
  return { error: "The sign-in link could not be sent. Try again in a moment." };
}
