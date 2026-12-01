/**
 * invite-member — an owner invites a teammate (dashboard Stage 5, migration 0045; owner decision 2026-11-29).
 *
 * The order is the security argument:
 *   1. a Bearer JWT is required (the gateway verified it already: config.toml verify_jwt), and Auth confirms it again
 *      (getUser) BEFORE the body is read: no session, no further step;
 *   2. the body — at most 2 KB, read only now — names an address and a role (or an invitation to resend), nothing else;
 *   3. the service role calls begin_invitation_as / resend_invitation_as with the uid AUTH confirmed (never one from the
 *      body). These functions are callable by the service role only — no browser role can create or renew an invitation
 *      (so none exists without its email) — and re-derive everything from that uid: an owner of their own company, the
 *      normalised address, a member or another company's member refused (one generic answer), one open invitation per
 *      (company, address), rate limits, the audit row; and they kill the address's earlier emailed link;
 *   4. the invite email goes to the address the DATABASE returned, never the body's, with the database's words (company,
 *      inviter); for an account an earlier invite created, those words are set on it first (Auth stores them only when
 *      it creates an account) — or no email goes out;
 *   5. invitation_sent_as records the account and the invited_at Auth returned — the token of THIS email — if the account's
 *      display data carries this invitation's words (the email named this company). Only that link can bind the account
 *      (0045 accept_invited_user), to this invitation's company and role, when the invitee opens it.
 *   The begin holds a 60 s lease on the address: until the record (or an abort, on any failure after the begin), another
 *   company's begin waits (QA429 address_busy), so it cannot slip in between and create the account with its own words.
 *
 * Pure: no imports. index.ts wires the real clients; handler_test.ts drives it with fakes (deno test, no network).
 */

export type Role = "owner" | "reviewer" | "viewer";

/** What begin / resend return (0045 invitation_result): the normalised address is the one the invite goes to; the
 *  company's name and the inviter are the email's words only (nothing reads them back for a decision); account_id is the
 *  account an earlier invite created for the address (null for a new address). */
export interface Invitation {
  invitation_id: string;
  email: string;
  role: Role;
  expires_at: string;
  created: boolean;
  company: string | null;
  invited_by: string | null;
  account_id: string | null;
}

/** The email's display data (the invite template prints it), from the database's answer only. */
export type InviteData = { company?: string | null; invited_by?: string | null };

export interface RpcError {
  code?: string;
  hint?: string | null;
  message?: string;
}

type SendError = { code?: string; status?: number; message?: string };
export type RpcName = "begin_invitation_as" | "resend_invitation_as" | "invitation_sent_as" | "invitation_abort_as";

export interface Deps {
  /** false when the platform did not provide the URL, the anon or the service key (fail closed). */
  configured: boolean;
  /** Auth's view of the caller's token: their uid, or null. */
  getUser(jwt: string): Promise<{ id: string } | null>;
  /** The service-role RPCs (0045 grants them to service_role only). */
  rpc(name: RpcName, args: Record<string, unknown>): Promise<{ data: unknown; error: RpcError | null }>;
  /** Auth admin: set an existing account's display metadata (user_metadata keys; null clears one). */
  setDisplay(userId: string, data: InviteData): Promise<{ error: { message?: string } | null }>;
  /** Auth admin invite (service role): the account and the invited_at Auth stamped on it — the email's token. */
  invite(email: string, data: InviteData): Promise<{ user: { id: string; invited_at: string | null } | null; error: SendError | null }>;
  log(event: string, detail: Record<string, unknown>): void;
}

/** The answers, one fixed sentence each — never the database's or Auth's own text. */
export const ANSWERS = {
  method_not_allowed: [405, "Use POST."],
  unauthenticated: [401, "Sign in again to invite a teammate."],
  payload_too_large: [413, "The request is too large."],
  invalid_input: [400, "The invitation could not be read — check the address and the role."],
  not_owner: [403, "Only an owner of your company can invite or resend."],
  already_member: [409, "That address already belongs to a member of your team."],
  removed_member: [409, "That address belongs to a member you removed — restore them from the Team page instead."],
  invitation_pending: [409, "That address already has a pending invitation with another role — revoke it first to change the role."],
  not_invitable: [422, "That address cannot be invited. Ask them to use another address, or contact support."],
  cooldown: [429, "An invitation was just sent to that address — wait a minute before resending."],
  rate_limited: [429, "Your company has sent many invitations in the last hour — try again later."],
  address_busy: [429, "An invitation to that address is being sent right now — try again in a minute."],
  not_found: [404, "That invitation was not found."],
  invitation_revoked: [410, "That invitation was revoked — invite the address again instead."],
  invitation_expired: [410, "That invitation has expired — invite the address again instead."],
  invitation_accepted: [410, "That invitation was already accepted."],
  email_not_sent: [502, "The invitation is recorded, but the email could not be sent — try Resend in a minute."],
  link_not_recorded: [502, "The email went out, but its link could not be confirmed — use Resend in a minute to send a working one."],
  unavailable: [503, "Invitations are not available right now — try again shortly."],
} as const satisfies Record<string, readonly [number, string]>;

export type AnswerCode = keyof typeof ANSWERS;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLES: readonly string[] = ["owner", "reviewer", "viewer"];
export const MAX_BODY = 2048;

export type Body = { action: "invite"; email: string; role: Role } | { action: "resend"; invitation_id: string };

/** The body as text, at most `max` bytes: "too_large" when the declared length or the stream passes the cap (the stream is
 *  cancelled — nothing past the cap is read); null when it is not UTF-8. */
export async function readBody(req: Request, max = MAX_BODY): Promise<string | "too_large" | null> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (!Number.isFinite(declared) || declared > max) return "too_large";
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return "too_large";
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(all);
  } catch {
    return null;
  }
}

/** The request body by shape only: the database judges the address (one rule, 0045 invitation_email). */
export function parseBody(text: string): Body | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o).sort().join(",");
  if (o.action === "invite" && keys === "action,email,role") {
    if (typeof o.email !== "string" || o.email.length === 0 || o.email.length > 320) return null;
    if (typeof o.role !== "string" || !ROLES.includes(o.role)) return null;
    return { action: "invite", email: o.email, role: o.role as Role };
  }
  if (o.action === "resend" && keys === "action,invitation_id") {
    if (typeof o.invitation_id !== "string" || !UUID.test(o.invitation_id)) return null;
    return { action: "resend", invitation_id: o.invitation_id.toLowerCase() };
  }
  return null;
}

/** "Bearer <token>" → the token; anything else → null. */
export function bearer(header: string | null): string | null {
  const m = /^Bearer ([A-Za-z0-9._~+/=-]+)$/.exec(header ?? "");
  return m ? m[1]! : null;
}

/** A refusal from 0045's RPCs (SQLSTATE + its hint) → the answer. Anything unknown is "unavailable" (fail closed). */
export function answerFor(e: RpcError): AnswerCode {
  switch (e.code) {
    case "QA401":
      return "unauthenticated";
    case "QA403":
      return "not_owner";
    case "22023":
      return "invalid_input";
    case "QA404":
      return "not_found";
    case "QA409":
      return e.hint === "already_member" || e.hint === "removed_member" || e.hint === "invitation_pending" ? e.hint : "unavailable";
    case "QA410":
      return e.hint === "revoked" ? "invitation_revoked" : e.hint === "expired" ? "invitation_expired" : e.hint === "accepted" ? "invitation_accepted" : "unavailable";
    case "QA422":
      return "not_invitable";
    case "QA429":
      return e.hint === "cooldown" ? "cooldown" : e.hint === "address_busy" ? "address_busy" : "rate_limited";
    default:
      return "unavailable";
  }
}

/** The RPC's result, by shape (the invitation's normalised address is the only one ever invited). */
export function parseInvitation(v: unknown): Invitation | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.invitation_id !== "string" || !UUID.test(o.invitation_id)) return null;
  if (typeof o.email !== "string" || !/^[^\s@]+@[^\s@]+$/.test(o.email)) return null;
  if (typeof o.role !== "string" || !ROLES.includes(o.role)) return null;
  if (typeof o.expires_at !== "string" || Number.isNaN(Date.parse(o.expires_at))) return null;
  if (typeof o.created !== "boolean") return null;
  if (o.account_id !== null && o.account_id !== undefined && (typeof o.account_id !== "string" || !UUID.test(o.account_id))) return null;
  const text = (x: unknown, max: number) => (typeof x === "string" && x.length > 0 && x.length <= max && !/[\u0000-\u001f<>]/.test(x) ? x : null);
  return {
    invitation_id: o.invitation_id, email: o.email, role: o.role as Role, expires_at: o.expires_at, created: o.created,
    company: text(o.company, 80), invited_by: text(o.invited_by, 320), account_id: typeof o.account_id === "string" ? o.account_id : null,
  };
}

function answer(code: AnswerCode): Response {
  const [status, message] = ANSWERS[code];
  return Response.json({ error: { code, message } }, { status, headers: { "cache-control": "no-store" } });
}

export function handler(deps: Deps): (req: Request) => Promise<Response> {
  return async (req) => {
    if (req.method !== "POST") return answer("method_not_allowed");
    // 1. who is calling — confirmed by Auth before the body is read
    const jwt = bearer(req.headers.get("authorization"));
    if (!jwt) return answer("unauthenticated");
    if (!deps.configured) {
      deps.log("invite-member: the platform keys are missing", {});
      return answer("unavailable");
    }
    let uid: string | null;
    try {
      uid = (await deps.getUser(jwt))?.id ?? null;
    } catch {
      uid = null;
    }
    if (!uid || !UUID.test(uid)) return answer("unauthenticated");

    // 2. what they ask: at most MAX_BODY bytes, an invite or a resend by shape
    const text = await readBody(req);
    if (text === "too_large") return answer("payload_too_large");
    const body = text === null ? null : parseBody(text);
    if (!body) return answer("invalid_input");

    // 3. the database decides, for the uid Auth confirmed: owner of their own company, the address, idempotency, rate
    //    limits, audit; the address's earlier link dies
    const { data, error } = body.action === "invite"
      ? await deps.rpc("begin_invitation_as", { p_uid: uid, p_email: body.email, p_role: body.role })
      : await deps.rpc("resend_invitation_as", { p_uid: uid, p_invitation_id: body.invitation_id });
    if (error) {
      const code = answerFor(error);
      if (code === "unavailable") deps.log("invite-member: the invitation RPC failed", { action: body.action, code: error.code ?? null });
      return answer(code);
    }
    const inv = parseInvitation(data);
    if (!inv) {
      deps.log("invite-member: the invitation RPC returned an unexpected shape", { action: body.action });
      return answer("unavailable");
    }

    // from here on, any failure ends the address's in-flight lease at once (another company may then begin); best effort —
    // the lease lapses after 60 s anyway — and the answer is the failure's, whatever the abort did
    const fail = async (code: AnswerCode): Promise<Response> => {
      await deps.rpc("invitation_abort_as", { p_uid: uid, p_invitation_id: inv.invitation_id }).catch(() => undefined);
      return answer(code);
    };

    // 4. the email, to the address the database recorded, in the database's words
    const display: InviteData = {};
    if (inv.company) display.company = inv.company;
    if (inv.invited_by) display.invited_by = inv.invited_by;
    if (inv.account_id) {
      // an account an earlier invite created keeps its first words unless they are replaced: every key is set (null clears)
      const set = await deps.setDisplay(inv.account_id, { company: inv.company, invited_by: inv.invited_by })
        .catch((e: unknown) => ({ error: { message: String(e) } }));
      if (set.error) {
        deps.log("invite-member: the account's display data could not be set", { invitation_id: inv.invitation_id });
        return fail("email_not_sent");
      }
    }
    const sent = await deps.invite(inv.email, display).catch((e: unknown) => ({ user: null, error: { message: String(e) } as SendError }));
    if (sent.error) {
      deps.log("invite-member: Auth did not send the invite", { invitation_id: inv.invitation_id, code: sent.error.code ?? null, status: sent.error.status ?? null });
      // Auth's own hourly email limit is a rate limit, not "try again in a minute"
      return fail(sent.error.code === "email_exists" ? "not_invitable" : sent.error.status === 429 ? "rate_limited" : "email_not_sent");
    }

    // 5. this email's token is the one that may bind: recorded, or the owner is told to resend
    const account = sent.user;
    const recorded = account && UUID.test(account.id) && account.invited_at
      ? await deps.rpc("invitation_sent_as", { p_uid: uid, p_invitation_id: inv.invitation_id, p_user_id: account.id, p_invited_at: account.invited_at })
        .catch((e: unknown) => ({ data: null, error: { message: String(e) } as RpcError }))
      : { data: null, error: { code: "no_account" } as RpcError };
    if (recorded.error) {
      deps.log("invite-member: the email's token was not recorded", { invitation_id: inv.invitation_id, code: recorded.error.code ?? null, hint: recorded.error.hint ?? null });
      return fail("link_not_recorded");
    }
    return Response.json(
      { invitation: { id: inv.invitation_id, email: inv.email, role: inv.role, expires_at: inv.expires_at }, created: inv.created },
      { status: inv.created ? 201 : 200, headers: { "cache-control": "no-store" } },
    );
  };
}
