/**
 * Light / Dark / Auto, remembered per browser (localStorage — a viewer convenience, never shared state), and the
 * sidebar's collapsed state. The pre-paint script below runs in <head> before the first paint, so the page is
 * never shown in the wrong theme; it is the same rule as parseThemePref + resolveTheme (theme.test.ts runs it
 * against every stored value and system setting). The stylesheet keys on <html data-theme>, with a
 * prefers-color-scheme fallback when scripts are off.
 */

export type ThemePref = "light" | "dark" | "auto";
export type Theme = "light" | "dark";
export type Rail = "expanded" | "collapsed";

export const THEME_PREFS: readonly ThemePref[] = ["light", "dark", "auto"];
export const THEME_KEY = "qa-theme";
export const RAIL_KEY = "qa-rail";

export function parseThemePref(raw: unknown): ThemePref {
  return raw === "light" || raw === "dark" || raw === "auto" ? raw : "auto";
}

export function resolveTheme(pref: ThemePref, systemDark: boolean): Theme {
  return pref === "auto" ? (systemDark ? "dark" : "light") : pref;
}

/** The collapsed rail's single theme button: Light → Dark → Auto → Light. */
export function nextThemePref(pref: ThemePref): ThemePref {
  return pref === "light" ? "dark" : pref === "dark" ? "auto" : "light";
}

export function parseRail(raw: unknown): Rail {
  return raw === "collapsed" ? "collapsed" : "expanded";
}

/** Inline, synchronous, self-contained; every storage and media access guarded (private windows, blocked storage). */
export const THEME_SCRIPT =
  "(function(){var d=document.documentElement,p=\"auto\",r=\"expanded\",m=false;" +
  `try{var s=localStorage.getItem("${THEME_KEY}");if(s==="light"||s==="dark"||s==="auto")p=s;if(localStorage.getItem("${RAIL_KEY}")==="collapsed")r="collapsed"}catch(e){}` +
  'try{m=!!window.matchMedia("(prefers-color-scheme: dark)").matches}catch(e){}' +
  'd.setAttribute("data-theme-pref",p);d.setAttribute("data-theme",p==="auto"?(m?"dark":"light"):p);d.setAttribute("data-rail",r)})()';
