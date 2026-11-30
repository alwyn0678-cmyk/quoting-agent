/**
 * invite-member's handler, driven with fakes: no network, no keys (`deno test supabase/functions/`). What each proves:
 *   - no session, a malformed header or a token Auth rejects: 401 before any RPC or invite;
 *   - a caller who is not an owner (QA403), another company's member's address (QA422), a pending invitation with another
 *     role, a removed member: the database's refusal is the answer, and the service role is never used;
 *   - the invite goes to the address the DATABASE returned (normalised), never the body's spelling;
 *   - idempotency: inviting the same address again answers with the same invitation (200, created false) and resends;
 *     a resend inside the cooldown is 429 with no email;
 *   - a revoked or expired invitation cannot be resent (410), and an unknown or other company's id is 404;
 *   - the platform keys missing, an RPC failure or an unexpected shape: fail closed (503), never an email;
 *   - Auth failing to send: 502 with the invitation recorded; every answer is a fixed sentence, never upstream text.
 */
import { ANSWERS, answerFor, bearer, handler, parseBody, type Deps, type RpcError } from "./handler.ts";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}
function eq<T>(actual: T, expected: T, msg: string): void {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${msg}: expected ${e}, got ${a}`);
}

const INV = "5e450000-0000-4000-8000-0000000000a1";
const OWNER = "1e450000-0000-4000-8000-0000000000a1";
const okInvitation = (created: boolean, email = "new.member@example.test") => ({
  invitation_id: INV, email, role: "reviewer", state: "pending", expires_at: "2026-12-07T10:00:00+00:00", created,
  company: "Linkport Forwarders BV", invited_by: "owner@example.test",
});

interface World {
  user: string | null;
  rpc: (name: string, args: Record<string, unknown>) => { data: unknown; error: RpcError | null };
  inviteError?: { code?: string; status?: number; message?: string } | null;
  configured?: boolean;
}

function run(world: World) {
  const calls = { getUser: [] as string[], rpc: [] as { name: string; args: Record<string, unknown> }[], invite: [] as string[], data: [] as unknown[], logs: [] as string[] };
  const deps: Deps = {
    configured: world.configured ?? true,
    userClient: (jwt) => ({
      getUser: (token) => {
        calls.getUser.push(`${jwt}|${token}`);
        return Promise.resolve(world.user ? { id: world.user } : null);
      },
      rpc: (name, args) => {
        calls.rpc.push({ name, args });
        return Promise.resolve(world.rpc(name, args));
      },
    }),
    invite: (email, data) => {
      calls.invite.push(email);
      calls.data.push(data);
      return Promise.resolve({ error: world.inviteError ?? null });
    },
    log: (event) => void calls.logs.push(event),
  };
  return { h: handler(deps), calls };
}

function post(body: unknown, auth: string | null = "Bearer owner.jwt.token"): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (auth !== null) headers.set("authorization", auth);
  return new Request("http://local/functions/v1/invite-member", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
}

async function json(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}
const code = async (res: Response) => ((await json(res)).error as { code: string }).code;
const INVITE = { action: "invite", email: "  New.Member@Example.TEST ", role: "reviewer" };

Deno.test("no Authorization header: 401, nothing read or written", async () => {
  const { h, calls } = run({ user: OWNER, rpc: () => ({ data: okInvitation(true), error: null }) });
  const res = await h(post(INVITE, null));
  eq(res.status, 401, "status");
  eq(await code(res), "unauthenticated", "code");
  eq(calls.getUser.length + calls.rpc.length + calls.invite.length, 0, "no call");
});

Deno.test("a malformed Authorization header (no Bearer, empty, two tokens): 401 before any call", async () => {
  for (const auth of ["owner.jwt.token", "Basic b3duZXI6cHc=", "Bearer ", "Bearer a b", "bearer owner.jwt.token"]) {
    const { h, calls } = run({ user: OWNER, rpc: () => ({ data: okInvitation(true), error: null }) });
    const res = await h(post(INVITE, auth));
    eq(res.status, 401, `status for ${JSON.stringify(auth)}`);
    eq(calls.rpc.length + calls.invite.length, 0, `no call for ${JSON.stringify(auth)}`);
  }
});

Deno.test("a token Auth rejects (expired, forged, signed out): 401, no RPC, no invite", async () => {
  const { h, calls } = run({ user: null, rpc: () => ({ data: okInvitation(true), error: null }) });
  const res = await h(post(INVITE, "Bearer forged.jwt.token"));
  eq(res.status, 401, "status");
  eq(calls.getUser, ["forged.jwt.token|forged.jwt.token"], "the token was checked with Auth, on a client carrying it");
  eq(calls.rpc.length + calls.invite.length, 0, "no call");
});

Deno.test("a reviewer or viewer (QA403): 403, and the service role is never used", async () => {
  const { h, calls } = run({ user: OWNER, rpc: () => ({ data: null, error: { code: "QA403", message: "begin_invitation: the reviewer role cannot invite" } }) });
  const res = await h(post(INVITE));
  eq(res.status, 403, "status");
  const body = await json(res);
  eq((body.error as { code: string }).code, "not_owner", "code");
  assert(!JSON.stringify(body).includes("begin_invitation"), "the database's text is never passed on");
  eq(calls.invite.length, 0, "no invite");
});

Deno.test("another company's member (QA422): one generic answer, the same for every reason, no invite", async () => {
  const { h, calls } = run({ user: OWNER, rpc: () => ({ data: null, error: { code: "QA422", hint: "not_invitable", message: "begin_invitation: x is a member of Other Co" } }) });
  const res = await h(post(INVITE));
  eq(res.status, 422, "status");
  const body = await json(res);
  eq(body, { error: { code: "not_invitable", message: ANSWERS.not_invitable[1] } }, "generic body");
  assert(!JSON.stringify(body).includes("Other Co"), "no other company is named");
  eq(calls.invite.length, 0, "no invite");
});

Deno.test("already a member, a removed member, a pending invitation with another role: 409 with the named reason, no invite", async () => {
  for (const hint of ["already_member", "removed_member", "invitation_pending"] as const) {
    const { h, calls } = run({ user: OWNER, rpc: () => ({ data: null, error: { code: "QA409", hint } }) });
    const res = await h(post(INVITE));
    eq(res.status, 409, `status ${hint}`);
    eq(await code(res), hint, `code ${hint}`);
    eq(calls.invite.length, 0, `no invite ${hint}`);
  }
});

Deno.test("the RPC runs as the caller with the body's address and role; the invite goes to the DATABASE's normalised address", async () => {
  const { h, calls } = run({ user: OWNER, rpc: () => ({ data: okInvitation(true), error: null }) });
  const res = await h(post(INVITE));
  eq(res.status, 201, "status");
  eq(calls.rpc, [{ name: "begin_invitation", args: { p_email: INVITE.email, p_role: "reviewer" } }], "the RPC call");
  eq(calls.invite, ["new.member@example.test"], "the invite's address");
  eq(calls.data, [{ company: "Linkport Forwarders BV", invited_by: "owner@example.test" }], "the email's words come from the database, never the body");
  eq(await json(res), { invitation: { id: INV, email: "new.member@example.test", role: "reviewer", expires_at: "2026-12-07T10:00:00+00:00" }, created: true }, "body");
});

Deno.test("idempotent: the same address again is the same invitation (200, created false), resent once", async () => {
  let n = 0;
  const { h, calls } = run({ user: OWNER, rpc: () => ({ data: okInvitation(n++ === 0), error: null }) });
  const first = await json(await h(post(INVITE)));
  const res = await h(post(INVITE));
  eq(res.status, 200, "second status");
  const second = await json(res);
  eq((second.invitation as { id: string }).id, (first.invitation as { id: string }).id, "the same invitation");
  eq(second.created, false, "not created again");
  eq(calls.invite.length, 2, "sent, then resent");
});

Deno.test("a resend inside the cooldown, or past the company's hourly cap: 429, no email", async () => {
  for (const [hint, expected] of [["cooldown", "cooldown"], ["tenant_hourly", "rate_limited"]] as const) {
    const { h, calls } = run({ user: OWNER, rpc: () => ({ data: null, error: { code: "QA429", hint } }) });
    const res = await h(post({ action: "resend", invitation_id: INV }));
    eq(res.status, 429, `status ${hint}`);
    eq(await code(res), expected, `code ${hint}`);
    eq(calls.invite.length, 0, `no email ${hint}`);
  }
});

Deno.test("resend: a revoked or expired invitation is gone (410); an unknown or other company's id is 404; no email", async () => {
  const cases: [RpcError, number, string][] = [
    [{ code: "QA410", hint: "revoked" }, 410, "invitation_revoked"],
    [{ code: "QA410", hint: "expired" }, 410, "invitation_expired"],
    [{ code: "QA410", hint: "accepted" }, 410, "invitation_accepted"],
    [{ code: "QA404" }, 404, "not_found"],
  ];
  for (const [error, status, c] of cases) {
    const { h, calls } = run({ user: OWNER, rpc: () => ({ data: null, error }) });
    const res = await h(post({ action: "resend", invitation_id: INV.toUpperCase() }));
    eq(res.status, status, `status ${c}`);
    eq(await code(res), c, `code ${c}`);
    eq(calls.rpc[0], { name: "resend_invitation", args: { p_invitation_id: INV } }, `the call ${c}`);
    eq(calls.invite.length, 0, `no email ${c}`);
  }
});

Deno.test("fail closed: the platform keys missing, an unknown RPC error or an unexpected shape → 503, never an email", async () => {
  const keyless = run({ user: OWNER, configured: false, rpc: () => ({ data: okInvitation(true), error: null }) });
  eq((await keyless.h(post(INVITE))).status, 503, "keys missing");
  eq(keyless.calls.rpc.length + keyless.calls.invite.length, 0, "keys missing: no call");
  for (const outcome of [
    { data: null, error: { code: "XX000", message: "boom" } },
    { data: null, error: { code: "QA409", hint: "something_new" } },
    { data: { invitation_id: INV, email: "a@b", role: "admin", expires_at: "x", created: true }, error: null },
    { data: "not an object", error: null },
  ]) {
    const { h, calls } = run({ user: OWNER, rpc: () => outcome });
    eq((await h(post(INVITE))).status, 503, `outcome ${JSON.stringify(outcome)}`);
    eq(calls.invite.length, 0, `no email for ${JSON.stringify(outcome)}`);
  }
});

Deno.test("the email's words: a company or inviter the database left out is left out (never filled from the request)", async () => {
  const { h, calls } = run({ user: OWNER, rpc: () => ({ data: { ...okInvitation(true), company: null, invited_by: null }, error: null }) });
  eq((await h(post({ ...INVITE, company: "Evil Co" }))).status, 400, "a body naming a company is not an invite");
  eq((await h(post(INVITE))).status, 201, "status");
  eq(calls.data, [{}], "nothing to show");
});

Deno.test("Auth's own email rate limit (429) reads as the rate limit, not 'try in a minute'", async () => {
  const { h } = run({ user: OWNER, rpc: () => ({ data: okInvitation(true), error: null }), inviteError: { status: 429, code: "over_email_send_rate_limit" } });
  const res = await h(post(INVITE));
  eq(res.status, 429, "status");
  eq(await code(res), "rate_limited", "code");
});

Deno.test("Auth failing to send: 502 (the invitation stays recorded); an address that became a confirmed account: 422", async () => {
  const down = run({ user: OWNER, rpc: () => ({ data: okInvitation(true), error: null }), inviteError: { status: 500, message: "smtp down: relay x" } });
  const res = await down.h(post(INVITE));
  eq(res.status, 502, "status");
  assert(!JSON.stringify(await json(res)).includes("smtp"), "Auth's text is never passed on");
  const exists = run({ user: OWNER, rpc: () => ({ data: okInvitation(true), error: null }), inviteError: { code: "email_exists", status: 422 } });
  eq((await exists.h(post(INVITE))).status, 422, "email_exists");
});

Deno.test("only POST; a body that is not exactly an invite or a resend is 400 before any call", async () => {
  const { h, calls } = run({ user: OWNER, rpc: () => ({ data: okInvitation(true), error: null }) });
  eq((await h(new Request("http://local/x", { method: "GET", headers: { authorization: "Bearer t" } }))).status, 405, "GET");
  for (const bad of [
    "not json", "[]", "null", { action: "invite", email: "a@b.c" }, { action: "invite", email: "a@b.c", role: "admin" },
    { action: "invite", email: "a@b.c", role: "viewer", tenant_id: "x" }, { action: "resend", invitation_id: "1" },
    { action: "remove", user_id: OWNER }, { action: "invite", email: "", role: "viewer" }, "x".repeat(3000),
  ]) {
    eq((await h(post(bad))).status, 400, `body ${JSON.stringify(bad).slice(0, 60)}`);
  }
  eq(calls.rpc.length + calls.invite.length, 0, "no call");
});

Deno.test("the pure parts: bearer, parseBody, answerFor", () => {
  eq(bearer("Bearer abc.def-ghi_jk"), "abc.def-ghi_jk", "bearer");
  eq(bearer(null), null, "no header");
  eq(parseBody(JSON.stringify({ role: "viewer", action: "invite", email: "a@b.c" })), { action: "invite", email: "a@b.c", role: "viewer" }, "key order free");
  eq(answerFor({ code: "QA401" }), "unauthenticated", "QA401");
  eq(answerFor({ code: "22023" }), "invalid_input", "22023");
  eq(answerFor({ code: "QA410", hint: "other" }), "unavailable", "unknown hint fails closed");
  for (const [c, [status, message]] of Object.entries(ANSWERS)) {
    assert(status >= 400 && status < 600 && message.length > 0 && !/[{}<>]/.test(message), `answer ${c} is a fixed plain sentence with an error status`);
  }
});
