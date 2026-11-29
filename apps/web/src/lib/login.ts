/**
 * The sign-in page's words (magic link, invite-only: shouldCreateUser false). The auth server's error text is never
 * shown as is — it is mapped to what the person can do next.
 */

/** A shape check before sending; whether the address has an account is the server's answer. */
export function isPlausibleEmail(raw: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw.trim());
}

export function describeSignInError(message: string): string {
  if (/signups? not allowed/i.test(message)) {
    return "That address has no account here. Sign-in is by invitation — ask your company's owner to add you.";
  }
  const wait = /after (\d{1,4}) seconds?/i.exec(message);
  if (wait) return `Too many requests — wait ${wait[1]} seconds, then send the link again.`;
  if (/rate limit/i.test(message)) return "Too many sign-in emails were sent recently. Wait a few minutes, then try again.";
  return "The sign-in link could not be sent. Try again in a moment.";
}
