import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET as callback } from "./callback/route";
import { POST as confirm } from "./accept/confirm/route";
import { POST as signout } from "./signout/route";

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
  it("callback: an invite link never uses its token on a GET (a mail scanner's prefetch) — it opens the accept page", async () => {
    const r = await callback(at("/auth/callback?token_hash=pkce_abc123&type=invite"));
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    expect(auth.exchange).not.toHaveBeenCalled();
    expect([r.status, r.headers.get("location")]).toEqual([307, "/auth/accept?token_hash=pkce_abc123"]);
  });
  it("callback: only the invite type is accepted with a token hash; another type or a malformed hash goes to /login", async () => {
    for (const q of ["token_hash=x&type=signup", "token_hash=x&type=recovery", "token_hash=x&type=email_change", "token_hash=x", "token_hash=&type=invite"]) {
      const r = await callback(at(`/auth/callback?${q}`));
      expect(r.headers.get("location"), q).toBe("/login?error=auth");
    }
    expect((await callback(at(`/auth/callback?token_hash=${encodeURIComponent("a b<c>")}&type=invite`))).headers.get("location")).toBe("/login?error=invite");
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });
  const accept = (body: string, headers: Record<string, string> = { origin: "http://127.0.0.1:3100", host: "127.0.0.1:3100" }) =>
    new Request("http://localhost:3100/auth/accept/confirm", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body });
  it("accept: the invitee's own press (a same-origin POST) verifies the token server-side (type invite) and lands on / (303)", async () => {
    const r = await confirm(accept("token_hash=pkce_abc123"));
    expect(auth.verifyOtp).toHaveBeenCalledWith({ type: "invite", token_hash: "pkce_abc123" });
    expect([r.status, r.headers.get("location")]).toEqual([303, "/"]);
  });
  it("accept: a POST from another site (login CSRF) or with no origin is refused (403), the token untouched", async () => {
    for (const h of [{ origin: "https://evil.example", host: "127.0.0.1:3100" }, { host: "127.0.0.1:3100" }, { origin: "null", host: "127.0.0.1:3100" }]) {
      const r = await confirm(accept("token_hash=pkce_abc123", h));
      expect(r.status, JSON.stringify(h)).toBe(403);
    }
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });
  it("accept: never replaces a session already signed in (sign out first); a malformed or expired token goes to /login?error=invite", async () => {
    auth.getUser.mockResolvedValue({ data: { user: { id: "u1", email: "someone@example.test" } } });
    let r = await confirm(accept("token_hash=pkce_abc123"));
    expect([r.status, r.headers.get("location")]).toEqual([303, "/auth/accept?signed_in=1"]);
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    auth.getUser.mockResolvedValue({ data: { user: null } });
    r = await confirm(accept("token_hash="));
    expect(r.headers.get("location")).toBe("/login?error=invite");
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    auth.verifyOtp.mockResolvedValue({ error: new Error("expired") });
    r = await confirm(accept("token_hash=old"));
    expect([r.status, r.headers.get("location")]).toEqual([303, "/login?error=invite"]);
  });
  it("sign-out: 303 to /login, relative", async () => {
    const r = await signout();
    expect(auth.signOut).toHaveBeenCalledOnce();
    expect([r.status, r.headers.get("location")]).toEqual([303, "/login"]);
  });
});
