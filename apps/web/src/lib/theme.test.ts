import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { nextThemePref, parseThemePref, parseRail, resolveTheme, RAIL_KEY, THEME_KEY, THEME_PREFS, THEME_SCRIPT } from "./theme.js";

const WEB = join(__dirname, "../..");

/** Runs the pre-paint script against a fake document/window/localStorage and returns the attributes it set. */
function runScript(opts: { stored?: Record<string, string>; systemDark?: boolean; storageThrows?: boolean; noMatchMedia?: boolean }) {
  const attrs: Record<string, string> = {};
  const documentElement = { setAttribute: (k: string, v: string) => (attrs[k] = v) };
  const localStorage = {
    getItem(k: string) {
      if (opts.storageThrows) throw new Error("SecurityError");
      return opts.stored?.[k] ?? null;
    },
  };
  const window = opts.noMatchMedia ? {} : { matchMedia: (q: string) => ({ matches: q === "(prefers-color-scheme: dark)" && !!opts.systemDark }) };
  new Function("document", "window", "localStorage", THEME_SCRIPT)({ documentElement }, window, localStorage);
  return attrs;
}

describe("theme — Light / Dark / Auto, remembered per browser", () => {
  it("a stored preference is read back exactly; anything else is Auto", () => {
    for (const p of THEME_PREFS) expect(parseThemePref(p)).toBe(p);
    for (const junk of [null, undefined, "", "DARK", "sepia", "dark ", 1, {}]) expect(parseThemePref(junk)).toBe("auto");
  });

  it("Auto follows the system; Light and Dark ignore it", () => {
    expect(resolveTheme("auto", true)).toBe("dark");
    expect(resolveTheme("auto", false)).toBe("light");
    for (const sys of [true, false]) {
      expect(resolveTheme("light", sys)).toBe("light");
      expect(resolveTheme("dark", sys)).toBe("dark");
    }
  });

  it("the rail button cycles Light → Dark → Auto → Light", () => {
    expect(nextThemePref("light")).toBe("dark");
    expect(nextThemePref("dark")).toBe("auto");
    expect(nextThemePref("auto")).toBe("light");
  });

  it("the sidebar's collapsed state is remembered; anything else is the labelled sidebar", () => {
    expect(parseRail("collapsed")).toBe("collapsed");
    for (const junk of [null, "expanded", "COLLAPSED", 0]) expect(parseRail(junk)).toBe("expanded");
  });
});

describe("theme — the pre-paint script (no flash of the wrong theme)", () => {
  it("sets the theme the same pure rule resolves, for every stored value and system setting", () => {
    for (const stored of [undefined, "light", "dark", "auto", "garbage"]) {
      for (const systemDark of [true, false]) {
        const attrs = runScript({ stored: stored ? { [THEME_KEY]: stored } : {}, systemDark });
        const pref = parseThemePref(stored ?? null);
        expect(attrs["data-theme-pref"], `${stored}/${systemDark}`).toBe(pref);
        expect(attrs["data-theme"], `${stored}/${systemDark}`).toBe(resolveTheme(pref, systemDark));
      }
    }
  });

  it("restores the collapsed sidebar before paint", () => {
    expect(runScript({ stored: { [RAIL_KEY]: "collapsed" } })["data-rail"]).toBe("collapsed");
    expect(runScript({})["data-rail"]).toBe("expanded");
  });

  it("never throws: blocked storage falls back to Auto, a missing matchMedia to light", () => {
    expect(runScript({ storageThrows: true, systemDark: true })).toMatchObject({ "data-theme-pref": "auto", "data-theme": "dark" });
    expect(runScript({ stored: { [THEME_KEY]: "auto" }, noMatchMedia: true })).toMatchObject({ "data-theme": "light" });
  });

  it("is one self-contained statement with no markup-breaking characters", () => {
    expect(THEME_SCRIPT.startsWith("(function(){")).toBe(true);
    expect(THEME_SCRIPT).not.toMatch(/<\/?script|<!--/i);
  });

  it("is CSP-compatible: the policy has no script-src, or allows exactly this script by hash", () => {
    const conf = readFileSync(join(WEB, "next.config.mjs"), "utf8");
    const csp = /key:\s*"Content-Security-Policy",\s*value:\s*"([^"]+)"/.exec(conf)?.[1];
    expect(csp).toBeTruthy();
    const scriptSrc = csp!.split(";").map((d) => d.trim()).find((d) => /^script-src(\s|$)/.test(d));
    if (scriptSrc) {
      const hash = createHash("sha256").update(THEME_SCRIPT).digest("base64");
      expect(scriptSrc).toContain(`'sha256-${hash}'`);
    }
  });

  it("the root layout renders the script in <head>, before the body, and lets the DOM win on hydration", () => {
    const layout = readFileSync(join(WEB, "app/layout.tsx"), "utf8");
    const head = layout.indexOf("<head>");
    const script = layout.indexOf("THEME_SCRIPT", head);
    const body = layout.indexOf("<body");
    expect(head).toBeGreaterThan(-1);
    expect(script).toBeGreaterThan(head);
    expect(script).toBeLessThan(body);
    expect(layout).toMatch(/<html[^>]*suppressHydrationWarning/);
  });
});
