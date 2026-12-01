/**
 * invite-member's handler, driven with fakes: no network, no keys (`deno test supabase/functions/`). What each proves:
 *   - no session, a malformed header or a token Auth rejects: 401 before the body is read and before any RPC or invite;
 *   - the body is read only after Auth confirmed the caller, and at most 2 KB of it (413 past that, declared or streamed);
 *   - the RPCs are the service-role ones (begin_invitation_as / resend_invitation_as), given the uid AUTH confirmed —
 *     never a uid, tenant or role from the body; the database's refusals are the answers and the email is never sent;
 *   - the invite goes to the address the DATABASE returned (normalised), never the body's spelling; its words (company,
 *     inviter) come from the database only — and for an account an earlier invite created, they are set on it before
 *     the email (Auth stores them only when it creates an account), or no email goes out;
 *   - after Auth sent the email, its token is recorded (invitation_sent_as: the account and the invited_at Auth
 *     returned) — only that link can bind; recording refused or impossible → 502 link_not_recorded;
 *   - idempotency, cooldown, the hourly cap, revoked / expired / accepted / unknown invitations; fail closed (503) on
 *     missing keys, an unknown RPC error or an unexpected shape; every answer is a fixed sentence, never upstream text.
 */
import { ANSWERS, answerFor, bearer, handler, parseBody, readBody, type Deps, type RpcError } from "./handler.ts";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}
function eq<T>(actual: T, expected: T, msg: string): void {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${msg}: expected ${e}, got ${a}`);
}

const INV = "5e450000-0000-4000-8000-0000000000a1";
const OWNER = "1e450000-0000-4000-8000-0000000000a1";
const ACCOUNT = "1e450000-0000-4000-8000-0000000000e1";
const INVITED_AT = "2026-11-30T10:00:00.123456789Z";
const okInvitation = (created: boolean, extra: Record<string, unknown> = {}) => ({
  invitation_id: INV, email: "new.member@example.test", role: "reviewer", state: "pending", expires_at: "2026-12-07T10:00:00+00:00", created,
  company: "Linkport Forwarders BV", invited_by: "owner@example.test", account_id: null, ...extra,
});

type Outcome = { data: unknown; error: RpcError | null };
interface World {
  user: string | null;
  /** begin_invitation_as / resend_invitation_as */
  rpc: (name: string, args: Record<string, unknown>) => Outcome;
  /** invitation_sent_as (default: recorded) */
  sent?: Outcome;
  invite?: { user: { id: string; invited_at: string | null } | null; error: { code?: string; status?: number; message?: string } | null };
  display?: { error: { message?: string } | null };
  configured?: boolean;
}

function run(world: World) {
  const calls = {
    getUser: [] as string[], rpc: [] as { name: string; args: Record<string, unknown> }[], invite: [] as string[], data: [] as unknown[],
    display: [] as { userId: string; data: unknown }[], logs: [] as string[], order: [] as string[],
  };
  const deps: Deps = {
    configured: world.configured ?? true,
    getUser: (jwt) => {
      calls.getUser.push(jwt);
      calls.order.push("getUser");
      return Promise.resolve(world.user ? { id: world.user } : null);
    },
    rpc: (name, args) => {
      calls.rpc.push({ name, args });
      calls.order.push(name);
      if (name === "invitation_sent_as") return Promise.resolve(world.sent ?? { data: { invitation_id: INV, recorded: true }, error: null });
      if (name === "invitation_abort_as") return Promise.resolve({ data: { invitation_id: INV, released: true }, error: null });
      return Promise.resolve(world.rpc(name, args));
    },
    setDisplay: (userId, data) => {
      calls.display.push({ userId, data });
      calls.order.push("setDisplay");
      return Promise.resolve(world.display ?? { error: null });
    },
    invite: (email, data) => {
      calls.invite.push(email);
      calls.data.push(data);
      calls.order.push("invite");
      return Promise.resolve(world.invite ?? { user: { id: ACCOUNT, invited_at: INVITED_AT }, error: null });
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
/** A request whose body is a stream that records every read (and whether it was cancelled), with no Content-Length. */
function streamed(chunks: string[], auth = "Bearer owner.jwt.token") {
  const seen = { reads: 0, cancelled: false };
  const enc = new TextEncoder();
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      seen.reads++;
      if (i < chunks.length) c.enqueue(enc.encode(chunks[i++]));
      else c.close();
    },
    cancel() {
      seen.cancelled = true;
    },
  }, { highWaterMark: 0 }); // nothing is pulled until someone reads
  const req = new Request("http://local/functions/v1/invite-member", { method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body });
  return { req, seen };
}

async function json(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}
const code = async (res: Response) => ((await json(res)).error as { code: string }).code;
const INVITE = { action: "invite", email: "  New.Member@Example.TEST ", role: "reviewer" };
const ok = () => ({ data: okInvitation(true), error: null });

Deno.test("no Authorization header: 401, nothing read or written", async () => {
  const { h, calls } = run({ user: OWNER, rpc: ok });
  const res = await h(post(INVITE, null));
  eq(res.status, 401, "status");
  eq(await code(res), "unauthenticated", "code");
  eq(calls.getUser.length + calls.rpc.length + calls.invite.length, 0, "no call");
});

Deno.test("a malformed Authorization header (no Bearer, empty, two tokens): 401 before any call", async () => {
  for (const auth of ["owner.jwt.token", "Basic b3duZXI6cHc=", "Bearer ", "Bearer a b", "bearer owner.jwt.token"]) {
    const { h, calls } = run({ user: OWNER, rpc: ok });
    const res = await h(post(INVITE, auth));
    eq(res.status, 401, `status for ${JSON.stringify(auth)}`);
    eq(calls.getUser.length + calls.rpc.length + calls.invite.length, 0, `no call for ${JSON.stringify(auth)}`);
  }
});

Deno.test("a token Auth rejects (expired, forged, signed out): 401 and the body is never read", async () => {
  const { h, calls } = run({ user: null, rpc: ok });
  const { req, seen } = streamed([JSON.stringify(INVITE)], "Bearer forged.jwt.token");
  const res = await h(req);
  eq(res.status, 401, "status");
  eq(calls.getUser, ["forged.jwt.token"], "the token was checked with Auth");
  eq(seen.reads, 0, "the body was not read before Auth confirmed the caller");
  eq(calls.rpc.length + calls.invite.length, 0, "no call");
});

Deno.test("the body is read after Auth confirmed the caller, and at most 2 KB of it: 413 past that, nothing called", async () => {
  // declared too large: refused from the header, the stream untouched
  {
    const { h, calls } = run({ user: OWNER, rpc: ok });
    const req = new Request("http://local/x", { method: "POST", headers: { authorization: "Bearer t", "content-length": "100000" }, body: "{}" });
    const res = await h(req);
    eq(res.status, 413, "declared: status");
    eq(await code(res), "payload_too_large", "declared: code");
    eq(calls.rpc.length + calls.invite.length, 0, "declared: no call");
  }
  // streamed past the cap with no length: reading stops at the cap and the stream is cancelled
  {
    const { h, calls } = run({ user: OWNER, rpc: ok });
    const { req, seen } = streamed(["x".repeat(1500), "x".repeat(1500), "x".repeat(1500), "x".repeat(1500)]);
    const res = await h(req);
    eq(res.status, 413, "streamed: status");
    assert(seen.reads <= 3 && seen.cancelled, `streamed: stopped at the cap (reads ${seen.reads}, cancelled ${seen.cancelled})`);
    eq(calls.order, ["getUser"], "streamed: Auth first, then nothing");
  }
  // a valid body arrives in pieces: read whole
  {
    const { h, calls } = run({ user: OWNER, rpc: ok });
    const text = JSON.stringify(INVITE);
    const { req } = streamed([text.slice(0, 10), text.slice(10)]);
    eq((await h(req)).status, 201, "pieces: status");
    eq(calls.order[0], "getUser", "pieces: Auth first");
  }
});

Deno.test("readBody: the cap counts bytes, and a body that is not UTF-8 is unreadable", async () => {
  const mk = (b: BodyInit) => new Request("http://local/x", { method: "POST", body: b });
  eq(await readBody(mk("é".repeat(1024)), 2048), "é".repeat(1024), "2048 bytes: read");
  eq(await readBody(mk("é".repeat(1025)), 2048), "too_large", "2050 bytes: too large");
  eq(await readBody(mk(new Uint8Array([0xff, 0xfe, 0x41])), 2048), null, "not UTF-8");
  eq(await readBody(new Request("http://local/x", { method: "POST" }), 2048), "", "no body");
});

Deno.test("a reviewer or viewer (QA403): 403, and the email is never sent", async () => {
  const { h, calls } = run({ user: OWNER, rpc: () => ({ data: null, error: { code: "QA403", message: "begin_invitation: the reviewer role cannot invite" } }) });
  const res = await h(post(INVITE));
  eq(res.status, 403, "status");
  const body = await json(res);
  eq((body.error as { code: string }).code, "not_owner", "code");
  assert(!JSON.stringify(body).includes("begin_invitation"), "the database's text is never passed on");
  eq(calls.invite.length + calls.display.length, 0, "no email, no display change");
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

Deno.test("the service-role RPC gets the uid AUTH confirmed; the invite goes to the DATABASE's address; then its token is recorded", async () => {
  const { h, calls } = run({ user: OWNER, rpc: ok });
  const res = await h(post(INVITE));
  eq(res.status, 201, "status");
  eq(calls.order, ["getUser", "begin_invitation_as", "invite", "invitation_sent_as"], "the order");
  eq(calls.rpc[0], { name: "begin_invitation_as", args: { p_uid: OWNER, p_email: INVITE.email, p_role: "reviewer" } }, "begin");
  eq(calls.invite, ["new.member@example.test"], "the invite's address");
  eq(calls.data, [{ company: "Linkport Forwarders BV", invited_by: "owner@example.test" }], "the email's words come from the database, never the body");
  eq(calls.rpc[1], { name: "invitation_sent_as", args: { p_uid: OWNER, p_invitation_id: INV, p_user_id: ACCOUNT, p_invited_at: INVITED_AT } },
     "the account and the invited_at Auth returned are recorded");
  eq(calls.display.length, 0, "a new account gets its words from the invite itself");
  eq(await json(res), { invitation: { id: INV, email: "new.member@example.test", role: "reviewer", expires_at: "2026-12-07T10:00:00+00:00" }, created: true }, "body");
});

Deno.test("an account an earlier invite created: THIS invitation's words are set on it before the email (nulls clear the old ones)", async () => {
  const { h, calls } = run({ user: OWNER, rpc: () => ({ data: okInvitation(true, { account_id: ACCOUNT, company: null }), error: null }) });
  eq((await h(post(INVITE))).status, 201, "status");
  eq(calls.order, ["getUser", "begin_invitation_as", "setDisplay", "invite", "invitation_sent_as"], "the order");
  eq(calls.display, [{ userId: ACCOUNT, data: { company: null, invited_by: "owner@example.test" } }], "the earlier company's name is cleared, not kept");
});

Deno.test("an account whose words could not be set: no email (it would name the earlier company) — 502", async () => {
  const { h, calls } = run({ user: OWNER, rpc: () => ({ data: okInvitation(false, { account_id: ACCOUNT }), error: null }), display: { error: { message: "db down" } } });
  const res = await h(post(INVITE));
  eq(res.status, 502, "status");
  eq(await code(res), "email_not_sent", "code");
  eq(calls.invite.length, 0, "no email");
});

Deno.test("the token could not be recorded (refused, failed, or Auth returned no account): 502 link_not_recorded", async () => {
  const cases: World[] = [
    { user: OWNER, rpc: ok, sent: { data: null, error: { code: "QA409", hint: "token_mismatch" } } },
    { user: OWNER, rpc: ok, sent: { data: null, error: { code: "XX000", message: "connection reset" } } },
    { user: OWNER, rpc: ok, invite: { user: null, error: null } },
    { user: OWNER, rpc: ok, invite: { user: { id: ACCOUNT, invited_at: null }, error: null } },
  ];
  for (const [i, world] of cases.entries()) {
    const { h, calls } = run(world);
    const res = await h(post(INVITE));
    eq(res.status, 502, `case ${i}: status`);
    eq(await code(res), "link_not_recorded", `case ${i}: code`);
    eq(calls.invite.length, 1, `case ${i}: the email went out`);
  }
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

Deno.test("resend: resend_invitation_as with the confirmed uid; inside the cooldown or past the hourly cap 429, no email", async () => {
  {
    const { h, calls } = run({ user: OWNER, rpc: () => ({ data: okInvitation(false), error: null }) });
    eq((await h(post({ action: "resend", invitation_id: INV.toUpperCase() }))).status, 200, "resend status");
    eq(calls.rpc[0], { name: "resend_invitation_as", args: { p_uid: OWNER, p_invitation_id: INV } }, "the call");
    eq(calls.rpc[1]?.name, "invitation_sent_as", "recorded");
  }
  for (const [hint, expected] of [["cooldown", "cooldown"], ["tenant_hourly", "rate_limited"]] as const) {
    const { h, calls } = run({ user: OWNER, rpc: () => ({ data: null, error: { code: "QA429", hint } }) });
    const res = await h(post({ action: "resend", invitation_id: INV }));
    eq(res.status, 429, `status ${hint}`);
    eq(await code(res), expected, `code ${hint}`);
    eq(calls.invite.length, 0, `no email ${hint}`);
  }
});

Deno.test("resend: revoked, expired, accepted (410), superseded (the generic 422), unknown or another company's (404); no email", async () => {
  const cases: [RpcError, number, string][] = [
    [{ code: "QA410", hint: "revoked" }, 410, "invitation_revoked"],
    [{ code: "QA410", hint: "expired" }, 410, "invitation_expired"],
    [{ code: "QA410", hint: "accepted" }, 410, "invitation_accepted"],
    [{ code: "QA422", hint: "not_invitable" }, 422, "not_invitable"],
    [{ code: "QA404" }, 404, "not_found"],
  ];
  for (const [error, status, c] of cases) {
    const { h, calls } = run({ user: OWNER, rpc: () => ({ data: null, error }) });
    const res = await h(post({ action: "resend", invitation_id: INV }));
    eq(res.status, status, `status ${c}`);
    eq(await code(res), c, `code ${c}`);
    eq(calls.invite.length, 0, `no email ${c}`);
  }
});

Deno.test("fail closed: the platform keys missing, an unknown RPC error or an unexpected shape → 503, never an email", async () => {
  const keyless = run({ user: OWNER, configured: false, rpc: ok });
  eq((await keyless.h(post(INVITE))).status, 503, "keys missing");
  eq(keyless.calls.getUser.length + keyless.calls.rpc.length + keyless.calls.invite.length, 0, "keys missing: no call");
  for (const outcome of [
    { data: null, error: { code: "XX000", message: "boom" } },
    { data: null, error: { code: "QA409", hint: "something_new" } },
    { data: { invitation_id: INV, email: "a@b", role: "admin", expires_at: "x", created: true }, error: null },
    { data: okInvitation(true, { account_id: "not-a-uuid" }), error: null },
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
  eq((await h(post({ ...INVITE, p_uid: "1e450000-0000-4000-8000-0000000000b1" }))).status, 400, "a body naming a uid is not an invite");
  eq((await h(post(INVITE))).status, 201, "status");
  eq(calls.data, [{}], "nothing to show");
});

Deno.test("Auth's own email rate limit (429) reads as the rate limit, not 'try in a minute'", async () => {
  const { h } = run({ user: OWNER, rpc: ok, invite: { user: null, error: { status: 429, code: "over_email_send_rate_limit" } } });
  const res = await h(post(INVITE));
  eq(res.status, 429, "status");
  eq(await code(res), "rate_limited", "code");
});

Deno.test("Auth failing to send: 502 (the invitation stays recorded, no token recorded); a confirmed account: 422", async () => {
  const down = run({ user: OWNER, rpc: ok, invite: { user: null, error: { status: 500, message: "smtp down: relay x" } } });
  const res = await down.h(post(INVITE));
  eq(res.status, 502, "status");
  const body = await json(res);
  eq((body.error as { code: string }).code, "email_not_sent", "code");
  assert(!JSON.stringify(body).includes("smtp"), "Auth's text is never passed on");
  eq(down.calls.rpc.map((c) => c.name), ["begin_invitation_as", "invitation_abort_as"], "nothing recorded for an email that did not go out; the lease ended");
  const exists = run({ user: OWNER, rpc: ok, invite: { user: null, error: { code: "email_exists", status: 422 } } });
  eq((await exists.h(post(INVITE))).status, 422, "email_exists");
});

Deno.test("only POST; a body that is not exactly an invite or a resend is 400 before any RPC", async () => {
  const { h, calls } = run({ user: OWNER, rpc: ok });
  eq((await h(new Request("http://local/x", { method: "GET", headers: { authorization: "Bearer t" } }))).status, 405, "GET");
  for (const bad of [
    "not json", "[]", "null", { action: "invite", email: "a@b.c" }, { action: "invite", email: "a@b.c", role: "admin" },
    { action: "invite", email: "a@b.c", role: "viewer", tenant_id: "x" }, { action: "resend", invitation_id: "1" },
    { action: "remove", user_id: OWNER }, { action: "invite", email: "", role: "viewer" },
  ]) {
    eq((await h(post(bad))).status, 400, `body ${JSON.stringify(bad).slice(0, 60)}`);
  }
  eq(calls.rpc.length + calls.invite.length, 0, "no call");
});

Deno.test("another company's email to the address is in flight (QA429 address_busy): its own answer, no email", async () => {
  for (const action of [INVITE, { action: "resend", invitation_id: INV }]) {
    const { h, calls } = run({ user: OWNER, rpc: () => ({ data: null, error: { code: "QA429", hint: "address_busy", message: "begin_invitation: busy" } }) });
    const res = await h(post(action));
    eq(res.status, 429, `status ${action.action}`);
    eq(await code(res), "address_busy", `code ${action.action}`);
    eq(calls.invite.length + calls.display.length, 0, `no email ${action.action}`);
    eq(calls.rpc.map((c) => c.name).includes("invitation_abort_as"), false, `nothing to abort: the database refused the begin (${action.action})`);
  }
});

Deno.test("every failure after the begin ends the address's lease at once (invitation_abort_as, the confirmed uid); success does not", async () => {
  const abort = { name: "invitation_abort_as", args: { p_uid: OWNER, p_invitation_id: INV } };
  const cases: [string, World][] = [
    ["display data not set", { user: OWNER, rpc: () => ({ data: okInvitation(true, { account_id: ACCOUNT }), error: null }), display: { error: { message: "down" } } }],
    ["Auth did not send", { user: OWNER, rpc: ok, invite: { user: null, error: { status: 500 } } }],
    ["Auth's rate limit", { user: OWNER, rpc: ok, invite: { user: null, error: { status: 429 } } }],
    ["no account returned", { user: OWNER, rpc: ok, invite: { user: null, error: null } }],
    ["the record refused", { user: OWNER, rpc: ok, sent: { data: null, error: { code: "QA409", hint: "token_mismatch" } } }],
  ];
  for (const [label, world] of cases) {
    const { h, calls } = run(world);
    const res = await h(post(INVITE));
    assert(res.status >= 400, `${label}: an error answer`);
    eq(calls.rpc.at(-1), abort, `${label}: the lease ended`);
  }
  const fine = run({ user: OWNER, rpc: ok });
  eq((await fine.h(post(INVITE))).status, 201, "success");
  eq(fine.calls.rpc.some((c) => c.name === "invitation_abort_as"), false, "success: the record ended the lease, no abort");
});

Deno.test("the pure parts: bearer, parseBody, answerFor, the fixed answers", () => {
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
