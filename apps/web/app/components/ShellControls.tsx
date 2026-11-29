"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { nextThemePref, parseRail, parseThemePref, resolveTheme, RAIL_KEY, THEME_KEY, THEME_PREFS, type ThemePref } from "../../src/lib/theme";
import { keyIntent } from "../../src/lib/review";
import { Icon } from "./Icon";

/** The search entry point's event: whoever owns a search box (the review list, later a ⌘K palette backed by an
 *  RPC) listens for it and calls preventDefault() to say it took focus. */
export const SEARCH_EVENT = "qa:search";
/** The search box that answers it (the review list's). */
export const SEARCH_INPUT = ".rl-search input";

const root = () => document.documentElement;
const systemDark = () => {
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return false;
  }
};
function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* blocked storage: the choice lasts for this page only */
  }
}

function applyTheme(pref: ThemePref): void {
  root().setAttribute("data-theme-pref", pref);
  root().setAttribute("data-theme", resolveTheme(pref, systemDark()));
}

/** The preference the pre-paint script put on <html>; "auto" until mounted (the visual state is CSS on the attribute). */
function useThemePref(): [ThemePref | null, (p: ThemePref) => void] {
  const [pref, setPref] = useState<ThemePref | null>(null);
  useEffect(() => {
    setPref(parseThemePref(root().getAttribute("data-theme-pref")));
    // Auto follows the system live.
    let mq: MediaQueryList | null = null;
    try {
      mq = window.matchMedia("(prefers-color-scheme: dark)");
    } catch {
      return;
    }
    const onChange = () => {
      if (parseThemePref(root().getAttribute("data-theme-pref")) === "auto") applyTheme("auto");
    };
    mq.addEventListener("change", onChange);
    return () => mq?.removeEventListener("change", onChange);
  }, []);
  const choose = (p: ThemePref) => {
    applyTheme(p);
    store(THEME_KEY, p);
    setPref(p);
  };
  return [pref, choose];
}

const THEME_LABEL: Record<ThemePref, string> = { light: "Light", dark: "Dark", auto: "Auto" };
const THEME_ICON = { light: "sun", dark: "moon", auto: "auto" } as const;

/** Light / Dark / Auto: a labelled segmented control in the sidebar; one cycling button in the icon rail. */
export function ThemeSwitch() {
  const [pref, choose] = useThemePref();
  const next = nextThemePref(pref ?? "auto");
  return (
    <>
      <div className="theme-seg" role="radiogroup" aria-label="Theme">
        {THEME_PREFS.map((p) => (
          <button
            key={p}
            type="button"
            role="radio"
            aria-checked={pref === p}
            data-v={p}
            className="theme-opt"
            onClick={() => choose(p)}
            onKeyDown={(e) => {
              const i = THEME_PREFS.indexOf(p);
              const to = e.key === "ArrowRight" || e.key === "ArrowDown" ? THEME_PREFS[(i + 1) % 3] : e.key === "ArrowLeft" || e.key === "ArrowUp" ? THEME_PREFS[(i + 2) % 3] : null;
              if (to) {
                e.preventDefault();
                choose(to);
                (e.currentTarget.parentElement?.querySelector(`[data-v="${to}"]`) as HTMLElement | null)?.focus();
              }
            }}
            tabIndex={pref === p || (pref === null && p === "auto") ? 0 : -1}
          >
            <Icon name={THEME_ICON[p]} size={13} />
            <span>{THEME_LABEL[p]}</span>
          </button>
        ))}
      </div>
      <button type="button" className="theme-cycle icon-btn" onClick={() => choose(next)} aria-label={`Theme: ${THEME_LABEL[pref ?? "auto"]}. Switch to ${THEME_LABEL[next]}`} title={`Theme: ${THEME_LABEL[pref ?? "auto"]}`}>
        <Icon name={THEME_ICON[pref ?? "auto"]} size={16} />
      </button>
    </>
  );
}

/** Collapses the labelled sidebar to the icon rail (wide screens; below 1280 px the rail is the layout). */
export function RailToggle() {
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => setCollapsed(parseRail(root().getAttribute("data-rail")) === "collapsed"), []);
  const toggle = () => {
    const to = collapsed ? "expanded" : "collapsed";
    root().setAttribute("data-rail", to);
    store(RAIL_KEY, to);
    setCollapsed(!collapsed);
  };
  return (
    <button type="button" className="rail-toggle icon-btn" onClick={toggle} aria-pressed={collapsed} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} title={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
      <Icon name="panel" size={16} />
    </button>
  );
}

/** Ask the page's search box for focus; true when one took it. */
function requestSearch(): boolean {
  return !window.dispatchEvent(new CustomEvent(SEARCH_EVENT, { cancelable: true }));
}

export function SearchButton() {
  const router = useRouter();
  return (
    <button type="button" className="side-search" onClick={() => requestSearch() || router.push("/inbox#search")} aria-keyshortcuts="/ Meta+K Control+K" title="Search requests (/ or ⌘K)">
      <Icon name="search" size={15} />
      <span className="side-search-t">Search requests</span>
      <kbd>⌘K</kbd>
    </button>
  );
}

/** / and ⌘K: focus the page's search box. A page without one ignores them — a key never navigates away (an
 *  unsaved settings edit is never lost to a shortcut); ⌘K inside another field is that field's. The sidebar's
 *  search button, a deliberate click, opens the inbox's search instead. */
export function GlobalKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const inEditable = !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
      const inSearch = !!t && t.matches(SEARCH_INPUT);
      const intent = keyIntent(
        { key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, inEditable, inSearch, isComposing: e.isComposing },
        { canApprove: false, hasReceipts: false },
      );
      if (intent?.kind !== "search") return;
      if (requestSearch()) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return null;
}
