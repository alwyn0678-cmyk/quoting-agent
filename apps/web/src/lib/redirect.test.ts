import { describe, expect, it } from "vitest";
import { relativeRedirect, safeNextPath } from "./redirect.js";

describe("relative redirects — the browser resolves them against the host it is on (127.0.0.1, a proxy's public host)", () => {
  it("Location is the bare path, with the status asked for", () => {
    const r = relativeRedirect("/login?error=auth");
    expect([r.status, r.headers.get("location")]).toEqual([307, "/login?error=auth"]);
    expect(relativeRedirect("/login", 303).status).toBe(303);
  });
  it("refuses anything but a same-origin path", () => {
    for (const p of ["//evil.example", "/\\evil.example", "https://evil.example/", "evil", ""]) {
      expect(() => relativeRedirect(p), p).toThrow(/not a same-origin path/);
    }
  });
  it("the next-path guard keeps '/' and '/x…' only", () => {
    expect(["/", "/usage", "/quotes?sel=1"].map(safeNextPath)).toEqual(["/", "/usage", "/quotes?sel=1"]);
    for (const p of ["//evil.example", "/\\evil.example", "https://evil.example", "@evil.example", "", null]) {
      expect(safeNextPath(p), String(p)).toBe("/");
    }
  });
});
