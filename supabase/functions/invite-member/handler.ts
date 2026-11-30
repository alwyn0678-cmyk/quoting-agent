/**
 * invite-member — an owner invites a teammate (dashboard Stage 5, migration 0045; owner decision 2026-11-29).
 *
 * The order is the security argument:
 *   1. a Bearer JWT is required (the gateway verified it already: config.toml verify_jwt), and Auth confirms it again
 *      (getUser): no session, no further step;
 *   2. as THAT user, a role-checked RPC records the invitation: begin_invitation(email, role) or resend_invitation(id).
 *      The database proves the caller is an owner of their own company (auth_tenant_id — never a tenant from the body),
 *      normalises the address, refuses a member, another company's member or an address another company has invited
 *      (one generic answer), keeps one invitation per (company, address), rate-limits and writes the audit row;
 *   3. only then does the platform's service role, which exists only inside this function, send the invite — to the
 *      address the database returned, never the body's — so a refused call never reaches Auth's admin API.
 * The new account's company and role are bound by the database (the auth.users triggers in 0045), from the invitation
 * record, when the invitee confirms by opening the link — never from anything a client sends.
 *
 * Pure: no imports. index.ts wires the real clients; handler_test.ts drives it with fakes (deno test, no network).
 */

export type Role = "owner" | "reviewer" | "viewer";

/** What the RPCs return (0045 invitation_result): the normalised address is the one the invite goes to; the company's
 *  name and the inviter are the email's words only (Auth's display data — nothing reads them back for a decision). */
export interface Invitation {
  invitation_id: string;
  email: string;
  role: Role;
  expires_at: string;
  created: boolean;
  company: string | null;
  invited_by: string | null;
}

/** The email's display data (the invite template prints it), from the database's answer only. */
export type InviteData = { company?: string; invited_by?: string };

export interface RpcError {
  code?: string;
  hint?: string | null;
  message?: string;
}

/** The caller's client: Auth's view of the token, and the RPCs run as that user (their JWT, under RLS). */
export interface UserClient {
  getUser(jwt: string): Promise<{ id: string } | null>;
  rpc(name: "begin_invitation" | "resend_invitation", args: Record<string, unknown>): Promise<{ data: unknown; error: RpcError | null }>;
}

export interface Deps {
  /** null when the platform did not provide the anon or service key (fail closed). */
  configured: boolean;
  userClient(jwt: string): UserClient;
  /** Auth admin invite with the service role (`data`: the email's words, stored as the new account's display metadata). */
  invite(email: string, data: InviteData): Promise<{ error: { code?: string; status?: number; message?: string } | null }>;
  log(event: string, detail: Record<string, unknown>): void;
}

/** The answers, one fixed sentence each — never the database's or Auth's own text. */
export const ANSWERS = {
  method_not_allowed: [405, "Use POST."],
  unauthenticated: [401, "Sign in again to invite a teammate."],
  invalid_input: [400, "The invitation could not be read — check the address and the role."],
  not_owner: [403, "Only an owner of your company can invite or resend."],
  already_member: [409, "That address already belongs to a member of your team."],
  removed_member: [409, "That address belongs to a member you removed — restore them from the Team page instead."],
  invitation_pending: [409, "That address already has a pending invitation with another role — revoke it first to change the role."],
  not_invitable: [422, "That address cannot be invited. Ask them to use another address, or contact support."],
  cooldown: [429, "An invitation was just sent to that address — wait a minute before resending."],
  rate_limited: [429, "Your company has sent many invitations in the last hour — try again later."],
  not_found: [404, "That invitation was not found."],
  invitation_revoked: [410, "That invitation was revoked — invite the address again instead."],
  invitation_expired: [410, "That invitation has expired — invite the address again instead."],
  invitation_accepted: [410, "That invitation was already accepted."],
  email_not_sent: [502, "The invitation is recorded, but the email could not be sent — try Resend in a minute."],
  unavailable: [503, "Invitations are not available right now — try again shortly."],
} as const satisfies Record<string, readonly [number, string]>;

export type AnswerCode = keyof typeof ANSWERS;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLES: readonly string[] = ["owner", "reviewer", "viewer"];
const MAX_BODY = 2048;

export type Body = { action: "invite"; email: string; role: Role } | { action: "resend"; invitation_id: string };

/** The request body by shape only: the database judges the address (one rule, 0045 invitation_email). */
export function parseBody(text: string): Body | null {
  if (text.length > MAX_BODY) return null;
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
      return e.hint === "cooldown" ? "cooldown" : "rate_limited";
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
  const text = (x: unknown, max: number) => (typeof x === "string" && x.length > 0 && x.length <= max && !/[\u0000-\u001f<>]/.test(x) ? x : null);
  return {
    invitation_id: o.invitation_id, email: o.email, role: o.role as Role, expires_at: o.expires_at, created: o.created,
    company: text(o.company, 80), invited_by: text(o.invited_by, 320),
  };
}

function answer(code: AnswerCode): Response {
  const [status, message] = ANSWERS[code];
  return Response.json({ error: { code, message } }, { status, headers: { "cache-control": "no-store" } });
}

export function handler(deps: Deps): (req: Request) => Promise<Response> {
  return async (req) => {
    if (req.method !== "POST") return answer("method_not_allowed");
    // 1. who is calling — before anything else is read or written
    const jwt = bearer(req.headers.get("authorization"));
    if (!jwt) return answer("unauthenticated");
    if (!deps.configured) {
      deps.log("invite-member: the platform keys are missing", {});
      return answer("unavailable");
    }
    const body = parseBody(await req.text());
    if (!body) return answer("invalid_input");
    const user = deps.userClient(jwt);
    let uid: string | null;
    try {
      uid = (await user.getUser(jwt))?.id ?? null;
    } catch {
      uid = null;
    }
    if (!uid) return answer("unauthenticated");

    // 2. the database decides, as the caller: owner of their own company, the address, idempotency, rate limit, audit
    const { data, error } = body.action === "invite"
      ? await user.rpc("begin_invitation", { p_email: body.email, p_role: body.role })
      : await user.rpc("resend_invitation", { p_invitation_id: body.invitation_id });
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

    // 3. only now the service role: the invite email, to the address the database recorded
    type SendError = { code?: string; status?: number; message?: string };
    const display: InviteData = {};
    if (inv.company) display.company = inv.company;
    if (inv.invited_by) display.invited_by = inv.invited_by;
    const sent: { error: SendError | null } = await deps.invite(inv.email, display).catch((e: unknown) => ({ error: { message: String(e) } }));
    if (sent.error) {
      deps.log("invite-member: Auth did not send the invite", { invitation_id: inv.invitation_id, code: sent.error.code ?? null, status: sent.error.status ?? null });
      // Auth's own hourly email limit is a rate limit, not "try again in a minute"
      return answer(sent.error.code === "email_exists" ? "not_invitable" : sent.error.status === 429 ? "rate_limited" : "email_not_sent");
    }
    return Response.json(
      { invitation: { id: inv.invitation_id, email: inv.email, role: inv.role, expires_at: inv.expires_at }, created: inv.created },
      { status: inv.created ? 201 : 200, headers: { "cache-control": "no-store" } },
    );
  };
}
