/**
 * The team (dashboard Stage 5, migration 0045). The database owns every decision — team_overview reads, set_member_role /
 * remove_member / restore_member / revoke_invitation act; creating and resending an invitation is the invite-member Edge
 * Function's alone (service-role RPCs given the uid Auth confirmed for the owner's token, never callable from the browser)
 * — and refuses anything else (QA403, QA404, QA409 last_owner / removed_member, …). This file
 * parses team_overview by an allowlist (fail closed: a malformed member or invitation is dropped, never the page), offers
 * the owner only what the database would accept (memberActions: the last active owner is never demoted or removed), mirrors
 * the address rule (invitation_email — a shared case table proves they agree) and turns refusals into plain sentences,
 * never the database's or the function's own text.
 */
import { ROLES, ROLE_LABEL, type Role } from "./roles";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// ── the address rule (0045 invitation_email) ─────────────────────────────────────────────────────────────────────────
/** invitation_email's pattern, character for character (team.test.ts compares them). ASCII only; an international domain
 *  is typed in its xn-- form. */
export const INVITE_EMAIL_PATTERN =
  "^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\\.[A-Za-z][A-Za-z0-9-]{0,61}[A-Za-z0-9]$";
const INVITE_EMAIL = new RegExp(INVITE_EMAIL_PATTERN);

/** The address an invitation goes to: trimmed (space, tab, CR, LF — as btrim in 0045), 6–254 characters, lowercased;
 *  null when the database would refuse it. */
export function normaliseInviteEmail(raw: string): string | null {
  const a = raw.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");
  return a.length >= 6 && a.length <= 254 && INVITE_EMAIL.test(a) ? a.toLowerCase() : null;
}

/** An invite link's one-time token hash, by shape (Auth's are hex or "pkce_…"); anything else is refused unread. */
export const INVITE_TOKEN = /^[A-Za-z0-9_.-]{1,512}$/;

/** How long Auth keeps an emailed link valid: its email OTP expiry — 24 hours at most on Supabase (the deploy note sets
 *  the hosted project to it; the local stack uses 1 hour). The invitation itself stays open longer (7 days, resendable). */
export const INVITE_LINK_HOURS = 24;

/** The last email's link has certainly expired: a Resend sends a fresh one. */
export function linkExpired(lastSentAt: string, now: Date): boolean {
  return now.getTime() - Date.parse(lastSentAt) > INVITE_LINK_HOURS * 3_600_000;
}

// ── team_overview ─────────────────────────────────────────────────────────────────────────────────────────────────────
export interface Member {
  user_id: string;
  email: string;
  /** The member's own name (their account's metadata): their words, shown as text; null when none. */
  name: string | null;
  role: Role;
  joined_at: string;
  /** false: the member predates 0045 and joined_at is their account's creation. */
  joined_known: boolean;
  last_sign_in_at: string | null;
  removed_at: string | null;
  you: boolean;
}
export interface Invitation {
  id: string;
  email: string;
  role: Role;
  state: "pending" | "expired";
  invited_by_email: string | null;
  created_at: string;
  expires_at: string;
  last_sent_at: string;
  send_count: number;
}
export interface Team {
  you: { user_id: string; role: Role };
  members: Member[];
  /** Active owners. */
  owners: number;
  /** Owners only; null for reviewers and viewers. */
  invitations: Invitation[] | null;
  limits: { expiry_days: number; cooldown_seconds: number; hourly: number; open: number };
}

// ── text a person typed, for display (0045 display_text) ────────────────────────────────────────────────────────────
/** Unicode's format characters (Cf: bidi overrides such as U+202E, zero-width and tag characters), as display_text's
 *  class in 0045 — team.test.ts compares both with \p{Cf}, code point for code point. */
const FORMAT_CHARS =
  /[\u{ad}\u{600}-\u{605}\u{61c}\u{6dd}\u{70f}\u{890}-\u{891}\u{8e2}\u{180e}\u{200b}-\u{200f}\u{202a}-\u{202e}\u{2060}-\u{2064}\u{2066}-\u{206f}\u{feff}\u{fff9}-\u{fffb}\u{110bd}\u{110cd}\u{13430}-\u{1343f}\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0001}\u{e0020}-\u{e007f}]/gu;
/** As the database shows a name: control characters (C0, DEL, C1) become a space, format characters go, surrounding
 *  spaces are trimmed, cut to `max` characters; null when nothing is left. */
export function displayText(s: string, max: number): string | null {
  const t = s.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").replace(FORMAT_CHARS, "").replace(/^ +| +$/g, "");
  const cut = Array.from(t).slice(0, max).join("");
  return cut.length > 0 ? cut : null;
}

const obj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isRole = (x: unknown): x is Role => typeof x === "string" && (ROLES as readonly string[]).includes(x);
const isTime = (x: unknown): x is string => typeof x === "string" && !Number.isNaN(Date.parse(x));
const timeOrNull = (x: unknown): x is string | null => x === null || isTime(x);
const count = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x) && x >= 0;

function member(x: unknown): Member | null {
  if (!obj(x)) return null;
  const { user_id, email, name, role, joined_at, joined_known, last_sign_in_at, removed_at, you } = x;
  if (typeof user_id !== "string" || !UUID.test(user_id) || typeof email !== "string" || !isRole(role) || !isTime(joined_at)) return null;
  if (typeof joined_known !== "boolean" || typeof you !== "boolean" || !timeOrNull(last_sign_in_at) || !timeOrNull(removed_at)) return null;
  return { user_id, email, name: typeof name === "string" ? displayText(name, 80) : null, role, joined_at, joined_known, last_sign_in_at, removed_at, you };
}

function invitation(x: unknown): Invitation | null {
  if (!obj(x)) return null;
  const { id, email, role, state, invited_by_email, created_at, expires_at, last_sent_at, send_count } = x;
  if (typeof id !== "string" || !UUID.test(id) || typeof email !== "string" || !isRole(role) || (state !== "pending" && state !== "expired")) return null;
  if (!(invited_by_email === null || typeof invited_by_email === "string") || !isTime(created_at) || !isTime(expires_at) || !isTime(last_sent_at) || !count(send_count)) return null;
  return { id, email, role, state, invited_by_email, created_at, expires_at, last_sent_at, send_count };
}

/** team_overview's payload by its allowlist; null when it is not one. */
export function parseTeam(x: unknown): Team | null {
  if (!obj(x) || !obj(x.you) || !Array.isArray(x.members) || !count(x.owners) || !obj(x.limits)) return null;
  const { user_id, role } = x.you;
  if (typeof user_id !== "string" || !UUID.test(user_id) || !isRole(role)) return null;
  const l = x.limits;
  if (!count(l.expiry_days) || !count(l.cooldown_seconds) || !count(l.hourly) || !count(l.open)) return null;
  if (!(x.invitations === null || Array.isArray(x.invitations))) return null;
  return {
    you: { user_id, role },
    members: x.members.map(member).filter((m): m is Member => m !== null),
    owners: x.owners,
    invitations: x.invitations === null ? null : (x.invitations as unknown[]).map(invitation).filter((i): i is Invitation => i !== null),
    limits: { expiry_days: l.expiry_days, cooldown_seconds: l.cooldown_seconds, hourly: l.hourly, open: l.open },
  };
}

export interface TeamReader {
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}
export async function readTeam(client: TeamReader): Promise<Team> {
  const { data, error } = await client.rpc("team_overview", {});
  if (error) throw error;
  const t = parseTeam(data);
  if (!t) throw new Error("team_overview: the payload is not a team");
  return t;
}

// ── what the owner may do to a member (the database's rules, so the page offers nothing it would refuse) ──────────────
export type Blocked = "current" | "last_owner" | "removed" | "not_owner";
export interface MemberActions {
  /** Each role with why it cannot be chosen (null: it can). */
  roles: { role: Role; disabled: Blocked | null }[];
  /** Why the member cannot be removed (null: they can; "removed": they already are). */
  remove: Blocked | null;
  restore: boolean;
}

/** Active owners other than this member. */
const otherOwners = (t: Team, m: Member) => t.members.filter((x) => x.role === "owner" && x.removed_at === null && x.user_id !== m.user_id).length;

export function memberActions(t: Team, m: Member): MemberActions {
  if (t.you.role !== "owner") return { roles: [], remove: "not_owner", restore: false };
  if (m.removed_at !== null) return { roles: ROLES.map((role) => ({ role, disabled: "removed" as const })), remove: "removed", restore: true };
  const lastOwner = m.role === "owner" && otherOwners(t, m) === 0;
  return {
    roles: ROLES.map((role) => ({ role, disabled: role === m.role ? "current" : lastOwner ? "last_owner" : null })),
    remove: lastOwner ? "last_owner" : null,
    restore: false,
  };
}

export const BLOCKED_REASON: Record<Exclude<Blocked, "current">, string> = {
  last_owner: "The company's only owner: make another member an owner first.",
  removed: "Removed — restore them first.",
  not_owner: "Only an owner can change the team.",
};

// ── the owner's forms ─────────────────────────────────────────────────────────────────────────────────────────────────
/** The invite form by shape (the database judges the address). */
export function readInviteForm(form: FormData): { email: string; role: Role } | null {
  const email = String(form.get("email") ?? "").trim();
  const role = String(form.get("role") ?? "");
  if (email.length === 0 || email.length > 320 || !isRole(role)) return null;
  return { email, role };
}

/** invite-member's answers, one sentence per code — its own (team.test.ts keeps the two equal). */
export const INVITE_MESSAGES = {
  method_not_allowed: "Use POST.",
  unauthenticated: "Sign in again to invite a teammate.",
  payload_too_large: "The request is too large.",
  invalid_input: "The invitation could not be read — check the address and the role.",
  not_owner: "Only an owner of your company can invite or resend.",
  already_member: "That address already belongs to a member of your team.",
  removed_member: "That address belongs to a member you removed — restore them from the Team page instead.",
  invitation_pending: "That address already has a pending invitation with another role — revoke it first to change the role.",
  not_invitable: "That address cannot be invited. Ask them to use another address, or contact support.",
  cooldown: "An invitation was just sent to that address — wait a minute before resending.",
  rate_limited: "Your company has sent many invitations in the last hour — try again later.",
  address_busy: "An invitation to that address is being sent right now — try again in a minute.",
  not_found: "That invitation was not found.",
  invitation_revoked: "That invitation was revoked — invite the address again instead.",
  invitation_expired: "That invitation has expired — invite the address again instead.",
  invitation_accepted: "That invitation was already accepted.",
  email_not_sent: "The invitation is recorded, but the email could not be sent — try Resend in a minute.",
  link_not_recorded: "The email went out, but its link could not be confirmed — use Resend in a minute to send a working one.",
  unavailable: "Invitations are not available right now — try again shortly.",
} as const;
type InviteCode = keyof typeof INVITE_MESSAGES;

/** The platform's own 404 (invite-member is not deployed yet — it waits on the project's email delivery): not a "try again". */
export const INVITES_NOT_SWITCHED_ON =
  "Invitations are not switched on yet: they need the project's email delivery (SMTP) set up and the invite function deployed. Ask the person who runs QuoteAgent.";

export type InviteResult = { ok: true; message: string } | { ok: false; message: string };

/** The function's answer as the owner reads it: a known code → its sentence; anything else → "unavailable". */
export function inviteAnswer(status: number, body: unknown): InviteResult {
  if (status >= 200 && status < 300 && obj(body) && obj(body.invitation) && typeof body.created === "boolean") {
    const inv = body.invitation;
    if (typeof inv.id === "string" && UUID.test(inv.id) && typeof inv.email === "string" && normaliseInviteEmail(inv.email) === inv.email && isRole(inv.role) && isTime(inv.expires_at)) {
      return {
        ok: true,
        message: body.created
          ? `Invitation sent to ${inv.email} as ${ROLE_LABEL[inv.role]}. It expires in 7 days.`
          : `Invitation sent again to ${inv.email}. It expires in 7 days.`,
      };
    }
  }
  const code = obj(body) && obj(body.error) ? body.error.code : undefined;
  if (typeof code === "string" && code in INVITE_MESSAGES) return { ok: false, message: INVITE_MESSAGES[code as InviteCode] };
  return { ok: false, message: status === 404 ? INVITES_NOT_SWITCHED_ON : INVITE_MESSAGES.unavailable };
}

export type InviteCall = { action: "invite"; email: string; role: Role } | { action: "resend"; invitation_id: string };
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Call invite-member as the signed-in owner: their OWN session token (Authorization) and the project's public key
 * (apikey, as every Supabase client sends) — the dashboard holds no service key. No token, no call. A network failure or a
 * timeout (15 s) is the generic answer; the function's text is never shown (inviteAnswer maps its code).
 */
export async function callInviteMember(fetchFn: Fetch, where: { url: string; anonKey: string; token: string | null }, call: InviteCall): Promise<InviteResult> {
  if (!where.token) return { ok: false, message: INVITE_MESSAGES.unauthenticated };
  let res: Response;
  try {
    res = await fetchFn(`${where.url.replace(/\/+$/, "")}/functions/v1/invite-member`, {
      method: "POST",
      headers: { authorization: `Bearer ${where.token}`, apikey: where.anonKey, "content-type": "application/json" },
      body: JSON.stringify(call),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return { ok: false, message: INVITE_MESSAGES.unavailable };
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return inviteAnswer(res.status, body);
}

/** An accepted act in one sentence — saying only what the database reported (revoke_invitation's link_revoked,
 *  remove_member's sessions_revoked), never more. */
export function teamActMessage(op: "revoke" | "role" | "remove" | "restore", data: unknown, role: Role | null): string {
  const d = obj(data) ? data : {};
  const changed = d.changed !== false;
  switch (op) {
    case "revoke":
      return d.link_revoked === true
        ? "Invitation revoked. The link in that email no longer works."
        : "Invitation revoked. Its link may still sign them in, but with no company and no access.";
    case "role":
      return changed && role ? `Role changed to ${ROLE_LABEL[role]}. It applies from their next page.` : "That is already their role.";
    case "remove":
      if (!changed) return "That member was already removed.";
      return d.sessions_revoked === true
        ? "Member removed. They lost access at once and were signed out everywhere."
        : "Member removed. They lost access at once; their open sign-ins end when they expire (within an hour).";
    case "restore":
      return changed ? "Member restored. They can sign in again with their email." : "That member already has access.";
  }
}

/** set_member_role / remove_member / restore_member / revoke_invitation refusals, by code and hint. */
export function describeTeamRefusal(e: { code?: unknown; hint?: unknown; message?: unknown } | null): string {
  const code = e?.code;
  const hint = e?.hint;
  if (code === "QA401") return "Sign in again to change the team.";
  if (code === "QA403") return "Only an owner of your company can change the team.";
  if (code === "QA404") return "That person is not a member of your team (or the invitation is not yours).";
  if (code === "QA409" && hint === "last_owner") return "A company keeps at least one owner — make another member an owner first.";
  if (code === "QA409" && hint === "removed_member") return "That member was removed — restore them first.";
  if (code === "QA410" && hint === "revoked") return "That invitation was already revoked.";
  if (code === "QA410" && hint === "accepted") return "That invitation was already accepted — the person is a member now.";
  if (code === "QA410" && hint === "expired") return "That invitation has expired.";
  if (code === "22023") return "That role is not one of owner, reviewer or viewer.";
  return "The team could not be changed. Please try again; if it keeps failing, check the server logs.";
}
