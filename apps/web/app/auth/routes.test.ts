import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET as callback } from "./callback/route";
import { POST as confirm } from "./accept/confirm/route";
import { POST as signout } from "./signout/route";
import { INVITE_COOKIE, readInviteCookie } from "../../src/lib/invite-cookie";

// Run by the root vitest; like the rest of apps/web/app it is outside both typechecks, so the routes'
// Next/Supabase imports never need apps/web's packages at the root. The session client is observed here.
const auth = vi.hoisted(() => ({ exchange: vi.fn(), signOut: vi.fn(), verifyOtp: vi.fn(), getUser: vi.fn() }));
vi.mock("../../lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { exchangeCodeForSession: auth.exchange, signOut: auth.signOut, verifyOtp: auth.verifyOtp, getUser: auth.getUser } }),
}));

// What Next hands a route handler when the browser is on 127.0.0.1 (it normalises the host to localhost).
const at = (path: string) => new Request(`http://localhost:3100${path}`);

describe("the auth routes redirect relatively, whatever host request.url reports", () => {
  beforeEach(() => {
    auth.exchange.mockReset().mockResolvedValue({ error: null });
    auth.signOut.mockReset().mockResolvedValue({ error: null });
    auth.verifyOtp.mockReset().mockResolvedValue({ error: null });
    auth.getUser.mockReset().mockResolvedValue({ data: { user: null } });
  });

  it("callback: a good code lands on next (307), relative", async () => {
    const r = await callback(at("/auth/callback?code=abc&next=/quotes"));
    expect(auth.exchange).toHaveBeenCalledWith("abc");
    expect([r.status, r.headers.get("location")]).toEqual([307, "/quotes"]);
  });
  it("callback: no next lands on /", async () => {
    expect((await callback(at("/auth/callback?code=abc"))).headers.get("location")).toBe("/");
  });
  it("callback: next never leaves the site — '//evil', '/\\evil', 'https://evil' all land on /", async () => {
    for (const next of ["//evil.example", "/\\evil.example", "https://evil.example"]) {
      const r = await callback(at(`/auth/callback?code=abc&next=${encodeURIComponent(next)}`));
      expect(r.headers.get("location"), next).toBe("/");
    }
  });
  it("callback: a failed or missing code goes back to /login?error=auth (307)", async () => {
    auth.exchange.mockResolvedValue({ error: new Error("expired") });
    for (const r of [await callback(at("/auth/callback?code=old")), await callback(at("/auth/callback"))]) {
      expect([r.status, r.headers.get("location")]).toEqual([307, "/login?error=auth"]);
    }
  });
  it("callback: an invite link never uses its token on a GET (a mail scanner's prefetch); the token moves into a short-lived httpOnly cookie, out of every URL", async () => {
    const r = await callback(at("/auth/callback?token_hash=pkce_abc123&type=invite"));
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    expect(auth.exchange).not.toHaveBeenCalled();
    expect([r.status, r.headers.get("location")]).toEqual([307, "/auth/accept"]);
    expect(r.headers.get("set-cookie")).toBe(`${INVITE_COOKIE}=pkce_abc123; Path=/auth/accept; Max-Age=600; HttpOnly; SameSite=Lax`);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("referrer-policy")).toBe("no-referrer");
    // behind TLS (the proxy says so) the cookie is Secure as well
    const tls = await callback(new Request("http://localhost:3100/auth/callback?token_hash=pkce_abc123&type=invite", { headers: { "x-forwarded-proto": "https" } }));
    expect(tls.headers.get("set-cookie")).toBe(`${INVITE_COOKIE}=pkce_abc123; Path=/auth/accept; Max-Age=600; HttpOnly; SameSite=Lax; Secure`);
  });
  it("callback: only the invite type is accepted with a token hash; another type or a malformed hash goes to /login, and no cookie is set", async () => {
    for (const q of ["token_hash=x&type=signup", "token_hash=x&type=recovery", "token_hash=x&type=email_change", "token_hash=x", "token_hash=&type=invite"]) {
      const r = await callback(at(`/auth/callback?${q}`));
      expect(r.headers.get("location"), q).toBe("/login?error=auth");
      expect(r.headers.get("set-cookie"), q).toBeNull();
    }
    const bad = await callback(at(`/auth/callback?token_hash=${encodeURIComponent("a b<c>")}&type=invite`));
    expect([bad.headers.get("location"), bad.headers.get("set-cookie")]).toEqual(["/login?error=invite", null]);
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });
  const SAME = { origin: "http://127.0.0.1:3100", host: "127.0.0.1:3100" };
  const accept = (headers: Record<string, string> = SAME, body = "") =>
    new Request("http://localhost:3100/auth/accept/confirm", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body });
  const withToken = (token: string, h: Record<string, string> = SAME) => accept({ ...h, cookie: `sb-x=1; ${INVITE_COOKIE}=${token}; other=2` });
  // an explicit past Expires as well as Max-Age=0: Next re-serializes a route's Set-Cookie when the session client sets
  // cookies in the same response, and drops Max-Age=0 (seen on the local stack) — Expires survives, so the cookie is deleted
  const CLEARED = `${INVITE_COOKIE}=; Path=/auth/accept; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax`;
  it("accept: the invitee's own press (a same-origin POST) verifies the cookie's token server-side (type invite), clears it, and lands on the 'is this you?' page (303) — never straight in", async () => {
    const r = await confirm(withToken("pkce_abc123"));
    expect(auth.verifyOtp).toHaveBeenCalledWith({ type: "invite", token_hash: "pkce_abc123" });
    expect([r.status, r.headers.get("location"), r.headers.get("set-cookie")]).toEqual([303, "/auth/accept/done", CLEARED]);
  });
  it("accept: a POST the browser marks as cross-site (Sec-Fetch-Site) is refused even when an Origin header matches", async () => {
    const r = await confirm(withToken("pkce_abc123", { ...SAME, "sec-fetch-site": "cross-site" }));
    expect(r.status).toBe(403);
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });
  it("accept: a token in the form (or the URL) is never used — only the cookie the callback set", async () => {
    const r = await confirm(accept(SAME, "token_hash=pkce_abc123"));
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    expect([r.status, r.headers.get("location")]).toEqual([303, "/login?error=invite"]);
    const q = await confirm(new Request("http://localhost:3100/auth/accept/confirm?token_hash=pkce_abc123", { method: "POST", headers: SAME }));
    expect(q.headers.get("location")).toBe("/login?error=invite");
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });
  it("accept: a POST from another site (login CSRF) or with no origin is refused (403), the token untouched", async () => {
    for (const h of [{ origin: "https://evil.example", host: "127.0.0.1:3100" }, { host: "127.0.0.1:3100" }, { origin: "null", host: "127.0.0.1:3100" }]) {
      const r = await confirm(withToken("pkce_abc123", h));
      expect(r.status, JSON.stringify(h)).toBe(403);
    }
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });
  it("accept: never replaces a session already signed in (sign out first); a malformed or expired token goes to /login?error=invite; the cookie is cleared every time", async () => {
    auth.getUser.mockResolvedValue({ data: { user: { id: "u1", email: "someone@example.test" } } });
    let r = await confirm(withToken("pkce_abc123"));
    expect([r.status, r.headers.get("location"), r.headers.get("set-cookie")]).toEqual([303, "/auth/accept?signed_in=1", CLEARED]);
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    auth.getUser.mockResolvedValue({ data: { user: null } });
    r = await confirm(withToken(encodeURIComponent("a b<c>")));
    expect([r.headers.get("location"), r.headers.get("set-cookie")]).toEqual(["/login?error=invite", CLEARED]);
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    auth.verifyOtp.mockResolvedValue({ error: new Error("expired") });
    r = await confirm(withToken("old"));
    expect([r.status, r.headers.get("location"), r.headers.get("set-cookie")]).toEqual([303, "/login?error=invite", CLEARED]);
  });
  it("the invite cookie by shape: read from a Cookie header only when it is a token hash", () => {
    expect(readInviteCookie(`a=1; ${INVITE_COOKIE}=pkce_x9; b=2`)).toBe("pkce_x9");
    for (const h of [null, "", "a=1", `${INVITE_COOKIE}=`, `${INVITE_COOKIE}=a%20b`, `x${INVITE_COOKIE}=pkce_x9`]) expect(readInviteCookie(h), String(h)).toBeNull();
  });
  const out = (headers: Record<string, string>) => new Request("http://localhost:3100/auth/signout", { method: "POST", headers });
  it("sign-out: a same-origin POST (Origin, or the browser's Sec-Fetch-Site) signs out at once: 303 to /login, relative", async () => {
    for (const h of [SAME, { ...SAME, "sec-fetch-site": "same-origin" }, { host: "127.0.0.1:3100", "sec-fetch-site": "same-origin" }]) {
      auth.signOut.mockClear();
      const r = await signout(out(h));
      expect(auth.signOut, JSON.stringify(h)).toHaveBeenCalledOnce();
      expect([r.status, r.headers.get("location")], JSON.stringify(h)).toEqual([303, "/login"]);
    }
  });
  it("sign-out: another site cannot sign a visitor out (logout CSRF) — a foreign Origin, a cross-site fetch, or no proof at all is 403", async () => {
    for (const h of [{ origin: "https://evil.example", host: "127.0.0.1:3100" }, { ...SAME, "sec-fetch-site": "cross-site" }, { ...SAME, "sec-fetch-site": "same-site" },
                     { host: "127.0.0.1:3100" }, { origin: "null", host: "127.0.0.1:3100" }]) {
      const r = await signout(out(h));
      expect(r.status, JSON.stringify(h)).toBe(403);
    }
    expect(auth.signOut).not.toHaveBeenCalled();
  });
});
