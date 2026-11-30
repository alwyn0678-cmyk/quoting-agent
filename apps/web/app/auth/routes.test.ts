import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET as callback } from "./callback/route";
import { POST as signout } from "./signout/route";

// Run by the root vitest; like the rest of apps/web/app it is outside both typechecks, so the routes'
// Next/Supabase imports never need apps/web's packages at the root. The session client is observed here.
const auth = vi.hoisted(() => ({ exchange: vi.fn(), signOut: vi.fn(), verifyOtp: vi.fn() }));
vi.mock("../../lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { exchangeCodeForSession: auth.exchange, signOut: auth.signOut, verifyOtp: auth.verifyOtp } }),
}));

// What Next hands a route handler when the browser is on 127.0.0.1 (it normalises the host to localhost).
const at = (path: string) => new Request(`http://localhost:3100${path}`);

describe("the auth routes redirect relatively, whatever host request.url reports", () => {
  beforeEach(() => {
    auth.exchange.mockReset().mockResolvedValue({ error: null });
    auth.signOut.mockReset().mockResolvedValue({ error: null });
    auth.verifyOtp.mockReset().mockResolvedValue({ error: null });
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
  it("callback: an invite link's token hash is verified server-side (type invite) and lands on / — the session in cookies, never in a URL", async () => {
    const r = await callback(at("/auth/callback?token_hash=pkce_abc123&type=invite"));
    expect(auth.verifyOtp).toHaveBeenCalledWith({ type: "invite", token_hash: "pkce_abc123" });
    expect(auth.exchange).not.toHaveBeenCalled();
    expect([r.status, r.headers.get("location")]).toEqual([307, "/"]);
  });
  it("callback: only the invite type is accepted with a token hash; a failed or other one goes to /login?error=auth", async () => {
    for (const q of ["token_hash=x&type=signup", "token_hash=x&type=recovery", "token_hash=x&type=email_change", "token_hash=x", "token_hash=&type=invite"]) {
      auth.verifyOtp.mockClear();
      const r = await callback(at(`/auth/callback?${q}`));
      expect(auth.verifyOtp, q).not.toHaveBeenCalled();
      expect(r.headers.get("location"), q).toBe("/login?error=auth");
    }
    auth.verifyOtp.mockResolvedValue({ error: new Error("expired") });
    expect((await callback(at("/auth/callback?token_hash=old&type=invite"))).headers.get("location")).toBe("/login?error=invite");
  });
  it("sign-out: 303 to /login, relative", async () => {
    const r = await signout();
    expect(auth.signOut).toHaveBeenCalledOnce();
    expect([r.status, r.headers.get("location")]).toEqual([303, "/login"]);
  });
});
