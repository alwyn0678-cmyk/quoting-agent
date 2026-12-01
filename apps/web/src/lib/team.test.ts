import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  INVITE_EMAIL_PATTERN, INVITE_LINK_HOURS, INVITE_MESSAGES, INVITE_TOKEN, INVITES_NOT_SWITCHED_ON, callInviteMember, describeTeamRefusal, displayText, inviteAnswer, linkExpired, memberActions, normaliseInviteEmail, parseTeam, readInviteForm, teamActMessage,
  type Team,
} from "./team.js";

const ROOT = join(__dirname, "../../../..");
const MIGRATION_0045 = readFileSync(join(ROOT, "supabase/migrations/0045_team_alerts_activity.sql"), "utf8");
const PROOF = readFileSync(join(ROOT, "supabase/tests/dash_members_invitations.sql"), "utf8");
const HANDLER = readFileSync(join(ROOT, "supabase/functions/invite-member/handler.ts"), "utf8");

/** A SQL literal from the proof's case table: '' is a quote; E'…' knows \t and \n. */
function sqlLiteral(lit: string): string | null {
  if (lit === "null") return null;
  const e = lit.startsWith("E");
  const body = lit.slice(e ? 2 : 1, -1).replace(/''/g, "'");
  return e ? body.replace(/\\t/g, "\t").replace(/\\n/g, "\n") : body;
}

describe("the invitation address — one rule with the database", () => {
  it("the pattern is invitation_email's (0045), character for character", () => {
    const sql = /and a ~ '((?:[^']|'')+)' then/.exec(MIGRATION_0045)?.[1]?.replace(/''/g, "'");
    expect(sql).toBe(INVITE_EMAIL_PATTERN);
  });
  it("the proof's own case table: every input normalises (or is refused) exactly as in the database", () => {
    const block = PROOF.split("-- $cases$")[1]!.split("-- $end-cases$")[0]!;
    const cases = [...block.matchAll(/\((E?'(?:[^']|'')*'), (null|'(?:[^']|'')*')\)/g)].map((m) => [sqlLiteral(m[1]!), sqlLiteral(m[2]!)] as const);
    expect(cases.length).toBeGreaterThanOrEqual(25);
    for (const [input, expected] of cases) expect(normaliseInviteEmail(input!), JSON.stringify(input)).toBe(expected);
    // the generated lengths: 254 is the most, 255 is one too many
    const at254 = `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(58)}.ex`;
    expect(at254).toHaveLength(254);
    expect(normaliseInviteEmail(at254)).toBe(at254);
    expect(normaliseInviteEmail(`${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(59)}.ex`)).toBeNull();
  });
});

const member = (over: Partial<Team["members"][number]> = {}) => ({
  user_id: "1e450000-0000-4000-8000-0000000000a2", email: "reviewer@example.test", name: null, role: "reviewer" as const,
  joined_at: "2026-11-01T10:00:00Z", joined_known: true, last_sign_in_at: null, removed_at: null, you: false, ...over,
});
const OWNER = member({ user_id: "1e450000-0000-4000-8000-0000000000a1", email: "owner@example.test", role: "owner", you: true });
const team = (members = [OWNER, member()], invitations: Team["invitations"] = []): Team => ({
  you: { user_id: OWNER.user_id, role: "owner" }, members, owners: members.filter((m) => m.role === "owner" && !m.removed_at).length,
  invitations, limits: { expiry_days: 7, cooldown_seconds: 60, hourly: 20, open: 50 },
});

describe("team_overview's payload — allowlisted, fail closed", () => {
  it("keeps exactly the keys the page knows, and drops a malformed member or invitation (never the page)", () => {
    const raw = {
      you: { user_id: OWNER.user_id, role: "owner", extra: 1 },
      members: [{ ...OWNER, phone: "+31…", raw_user_meta_data: { a: 1 } }, { ...member(), role: "admin" }, member({ user_id: "1e450000-0000-4000-8000-0000000000a3", email: "viewer@example.test", role: "viewer" })],
      owners: 1,
      invitations: [
        { id: "5e450000-0000-4000-8000-0000000000a1", email: "new@example.test", role: "viewer", state: "pending", invited_by_email: "owner@example.test",
          created_at: "2026-11-30T09:00:00Z", expires_at: "2026-12-07T09:00:00Z", last_sent_at: "2026-11-30T09:00:00Z", send_count: 1, user_id: "x" },
        { id: "not-a-uuid", email: "x@example.test", role: "viewer", state: "pending" },
      ],
      limits: { expiry_days: 7, cooldown_seconds: 60, hourly: 20, open: 50 },
    };
    const t = parseTeam(raw)!;
    expect(t.members.map((m) => m.email)).toEqual(["owner@example.test", "viewer@example.test"]);
    expect(Object.keys(t.members[0]!).sort()).toEqual(["email", "joined_at", "joined_known", "last_sign_in_at", "name", "removed_at", "role", "user_id", "you"]);
    expect(Object.keys(t.you).sort()).toEqual(["role", "user_id"]);
    expect(t.invitations!.map((i) => i.email)).toEqual(["new@example.test"]);
    expect(Object.keys(t.invitations![0]!)).not.toContain("user_id");
  });
  it("a non-owner's payload has no invitations (null), and an unreadable payload is null", () => {
    const t = parseTeam({ you: { user_id: OWNER.user_id, role: "viewer" }, members: [OWNER], owners: 1, invitations: null, limits: { expiry_days: 7, cooldown_seconds: 60, hourly: 20, open: 50 } });
    expect(t!.invitations).toBeNull();
    for (const bad of [null, [], "x", { members: "no" }, { you: { role: "owner" }, members: [] }]) expect(parseTeam(bad)).toBeNull();
  });
  it("a member's name is shown as the text it is: a bidi override (U+202E) or a zero-width character is removed", () => {
    const rlo = String.fromCodePoint(0x202e), zwsp = String.fromCodePoint(0x200b), bel = String.fromCodePoint(7);
    const t = parseTeam({
      you: { user_id: OWNER.user_id, role: "owner" }, owners: 1, invitations: [], limits: { expiry_days: 7, cooldown_seconds: 60, hourly: 20, open: 50 },
      members: [member({ name: `Ada${rlo} evil${zwsp}` }), member({ user_id: "1e450000-0000-4000-8000-0000000000a3", name: `${rlo}${zwsp} ` }),
                member({ user_id: "1e450000-0000-4000-8000-0000000000a4", name: `Reviewer${bel}${rlo}A` })],
    })!;
    expect(t.members.map((m) => m.name)).toEqual(["Ada evil", null, "Reviewer A"]);
  });
});

describe("display text — the database's rule (0045 display_text), mirrored", () => {
  /** display_text's format class as written in 0045 (escapes only), as a JavaScript class. */
  function sqlFormatClass(): RegExp {
    const body = MIGRATION_0045.split("create or replace function public.display_text")[1]!.split("$$;")[0]!;
    const cls = /'\[(\\u00ad[^\]]+)\]'/.exec(body)?.[1];
    expect(cls, "display_text's class").toBeTruthy();
    return new RegExp(`[${cls!.replace(/\\U([0-9a-fA-F]{8})/g, (_, h: string) => `\\u{${h.replace(/^0+/, "")}}`)}]`, "u");
  }
  it("the database's class and this file's are exactly Unicode's format characters (Cf), code point for code point", () => {
    const sql = sqlFormatClass();
    const cf = /\p{Cf}/u;
    const differ: string[] = [];
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const ch = String.fromCodePoint(cp);
      const want = cf.test(ch);
      if (sql.test(ch) !== want || (displayText(`a${ch}b`, 80) === "ab") !== want) differ.push(cp.toString(16));
      if (differ.length > 5) break;
    }
    expect(differ).toEqual([]);
  });
  it("control characters become a space, format characters go, surrounding spaces trimmed, cut by characters, empty is null", () => {
    expect(displayText(`Ada${String.fromCodePoint(0x202e)} evil${String.fromCodePoint(0x200b)} x${String.fromCodePoint(0xe0041)}y${String.fromCodePoint(0xad)}z`, 80)).toBe("Ada evil xyz");
    expect(displayText(`a${String.fromCodePoint(10)}b`, 80)).toBe("a b");
    expect(displayText(` ${String.fromCodePoint(0x202e, 0x200f, 0xfeff)} `, 80)).toBeNull();
    expect(displayText("abcdef", 3)).toBe("abc");
    expect(displayText("😀😀😀", 2)).toBe("😀😀");
  });
});

describe("the role-change rules (the database decides; the page offers only what it would accept)", () => {
  it("an owner may give a member any other role", () => {
    const a = memberActions(team(), member());
    expect(a.roles.map((r) => [r.role, r.disabled])).toEqual([["owner", null], ["reviewer", "current"], ["viewer", null]]);
    expect(a.remove).toBeNull();
  });
  it("the last active owner can neither be demoted nor removed — themselves included", () => {
    const a = memberActions(team(), OWNER);
    expect(a.roles.find((r) => r.role === "reviewer")!.disabled).toBe("last_owner");
    expect(a.roles.find((r) => r.role === "viewer")!.disabled).toBe("last_owner");
    expect(a.remove).toBe("last_owner");
  });
  it("with a second active owner, either may step down; a removed owner does not count", () => {
    const second = member({ user_id: "1e450000-0000-4000-8000-0000000000a9", email: "second@example.test", role: "owner" });
    expect(memberActions(team([OWNER, second]), OWNER).remove).toBeNull();
    const gone = { ...second, removed_at: "2026-11-30T09:00:00Z" };
    expect(memberActions(team([OWNER, gone]), OWNER).remove).toBe("last_owner");
  });
  it("a removed member offers Restore only; a reviewer or viewer is offered nothing", () => {
    const gone = member({ removed_at: "2026-11-30T09:00:00Z" });
    const a = memberActions(team([OWNER, gone]), gone);
    expect(a.restore).toBe(true);
    expect(a.roles.every((r) => r.disabled !== null)).toBe(true);
    const asViewer = { ...team(), you: { user_id: OWNER.user_id, role: "viewer" as const } };
    expect(memberActions(asViewer, member())).toEqual({ roles: [], remove: "not_owner", restore: false });
  });
});

describe("the owner's forms and answers", () => {
  it("the invite form: an address and a role, by shape (the database judges the address)", () => {
    const f = (o: Record<string, string>) => { const d = new FormData(); for (const [k, v] of Object.entries(o)) d.set(k, v); return d; };
    expect(readInviteForm(f({ email: " New@Example.TEST ", role: "viewer" }))).toEqual({ email: "New@Example.TEST", role: "viewer" });
    expect(readInviteForm(f({ email: "new@example.test", role: "admin" }))).toBeNull();
    expect(readInviteForm(f({ email: "", role: "viewer" }))).toBeNull();
    expect(readInviteForm(f({ email: "x".repeat(400), role: "viewer" }))).toBeNull();
  });
  it("the dashboard's sentences are invite-member's, for exactly its codes", () => {
    const block = HANDLER.split("export const ANSWERS = {")[1]!.split("} as const")[0]!;
    const fn = Object.fromEntries([...block.matchAll(/^\s+([a-z_]+): \[(\d+), "([^"]+)"\],/gm)].map((m) => [m[1]!, m[3]!]));
    expect(Object.keys(fn).length).toBeGreaterThanOrEqual(15);
    expect(INVITE_MESSAGES).toEqual(fn);
  });
  it("an answer from the function: a known code reads its sentence; anything else is the generic one, never the body's text", () => {
    expect(inviteAnswer(201, { invitation: { id: "5e450000-0000-4000-8000-0000000000a1", email: "new@example.test", role: "viewer", expires_at: "2026-12-07T09:00:00Z" }, created: true }))
      .toEqual({ ok: true, message: "Invitation sent to new@example.test as Viewer. It expires in 7 days." });
    expect(inviteAnswer(200, { invitation: { id: "5e450000-0000-4000-8000-0000000000a1", email: "new@example.test", role: "viewer", expires_at: "2026-12-07T09:00:00Z" }, created: false }))
      .toEqual({ ok: true, message: "Invitation sent again to new@example.test. It expires in 7 days." });
    expect(inviteAnswer(422, { error: { code: "not_invitable", message: "anything" } })).toEqual({ ok: false, message: INVITE_MESSAGES.not_invitable });
    expect(inviteAnswer(409, { error: { code: "<script>", message: "<b>x</b>" } })).toEqual({ ok: false, message: INVITE_MESSAGES.unavailable });
    expect(inviteAnswer(200, { invitation: { email: "x" } })).toEqual({ ok: false, message: INVITE_MESSAGES.unavailable });
    expect(inviteAnswer(500, "not json")).toEqual({ ok: false, message: INVITE_MESSAGES.unavailable });
  });
  it("invite-member not deployed (the platform's own 404, no code of the function's): says invitations are not switched on, not 'try again'", () => {
    expect(inviteAnswer(404, { code: "NOT_FOUND", message: "Requested function was not found" })).toEqual({ ok: false, message: INVITES_NOT_SWITCHED_ON });
    expect(inviteAnswer(404, null)).toEqual({ ok: false, message: INVITES_NOT_SWITCHED_ON });
    expect(INVITES_NOT_SWITCHED_ON).not.toMatch(/try again/i);
    // the function's own not_found (a resend of an unknown invitation) keeps its sentence
    expect(inviteAnswer(404, { error: { code: "not_found", message: "x" } })).toEqual({ ok: false, message: INVITE_MESSAGES.not_found });
  });
  it("the server action calls invite-member with the owner's OWN session token (and the public key), never a service key", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const ok = async (url: string, init: RequestInit) => (calls.push({ url, init }), new Response(JSON.stringify({ invitation: { id: "5e450000-0000-4000-8000-0000000000a1", email: "new@example.test", role: "viewer", expires_at: "2026-12-07T09:00:00Z" }, created: true }), { status: 201 }));
    const r = await callInviteMember(ok, { url: "http://127.0.0.1:55621", anonKey: "public-anon-key", token: "owner.session.jwt" }, { action: "invite", email: "New@Example.test", role: "viewer" });
    expect(r.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("http://127.0.0.1:55621/functions/v1/invite-member");
    const h = new Headers(calls[0]!.init.headers);
    expect([h.get("authorization"), h.get("apikey"), h.get("content-type")]).toEqual(["Bearer owner.session.jwt", "public-anon-key", "application/json"]);
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ action: "invite", email: "New@Example.test", role: "viewer" });
    expect(calls[0]!.init.method).toBe("POST");
  });
  it("no session token: no call at all; a network failure or a timeout: the generic answer", async () => {
    let called = 0;
    const never = async () => (called++, new Response("{}"));
    expect(await callInviteMember(never, { url: "http://x", anonKey: "k", token: null }, { action: "resend", invitation_id: "5e450000-0000-4000-8000-0000000000a1" }))
      .toEqual({ ok: false, message: INVITE_MESSAGES.unauthenticated });
    expect(called).toBe(0);
    const down = async () => { throw new TypeError("fetch failed: ECONNREFUSED 10.0.0.1"); };
    expect(await callInviteMember(down, { url: "http://x", anonKey: "k", token: "t" }, { action: "resend", invitation_id: "5e450000-0000-4000-8000-0000000000a1" }))
      .toEqual({ ok: false, message: INVITE_MESSAGES.unavailable });
  });
  it("an invite link's token hash by shape; the emailed link's lifetime (24 h) is not the invitation's (7 days)", () => {
    for (const ok of ["pkce_abc123", "5f0e9c1a2b", "a.b-c_d"]) expect(INVITE_TOKEN.test(ok), ok).toBe(true);
    for (const bad of ["", "a b", "a<b>", "x".repeat(513), "a&type=recovery"]) expect(INVITE_TOKEN.test(bad), bad).toBe(false);
    const now = new Date("2026-11-30T12:00:00Z");
    expect(linkExpired("2026-11-29T12:00:00Z", now)).toBe(false);
    expect(linkExpired("2026-11-29T11:59:59Z", now)).toBe(true);
    expect(INVITE_LINK_HOURS).toBe(24);
  });
  it("an act's outcome says only what the database reported (the link killed, the sessions ended — or not)", () => {
    expect(teamActMessage("revoke", { link_revoked: true }, null)).toBe("Invitation revoked. The link in that email no longer works.");
    expect(teamActMessage("revoke", { link_revoked: false }, null)).toMatch(/may still sign them in.*no company/);
    expect(teamActMessage("remove", { changed: true, sessions_revoked: true }, null)).toBe("Member removed. They lost access at once and were signed out everywhere.");
    expect(teamActMessage("remove", { changed: true, sessions_revoked: false }, null)).toMatch(/lost access at once; .*within an hour/);
    expect(teamActMessage("remove", { changed: false }, null)).toBe("That member was already removed.");
    expect(teamActMessage("role", { changed: true }, "viewer")).toBe("Role changed to Viewer. It applies from their next page.");
    expect(teamActMessage("role", { changed: false }, "viewer")).toBe("That is already their role.");
    expect(teamActMessage("restore", { changed: true }, null)).toBe("Member restored. They can sign in again with their email.");
    expect(teamActMessage("restore", null, null)).toBe("Member restored. They can sign in again with their email.");
  });
  it("the team RPCs' refusals in plain English, by code and hint", () => {
    expect(describeTeamRefusal({ code: "QA409", hint: "last_owner" })).toMatch(/at least one owner/);
    expect(describeTeamRefusal({ code: "QA409", hint: "removed_member" })).toMatch(/restore/i);
    expect(describeTeamRefusal({ code: "QA403" })).toMatch(/only an owner/i);
    expect(describeTeamRefusal({ code: "QA404" })).toMatch(/not a member/i);
    expect(describeTeamRefusal({ code: "QA410", hint: "revoked" })).toMatch(/revoked/);
    expect(describeTeamRefusal({ code: "XX000", message: "secret db text" })).not.toMatch(/secret/);
  });
});
