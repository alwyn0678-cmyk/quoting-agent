"use client";

import { useEffect, useState } from "react";
import { nextThemePref, parseRail, parseThemePref, resolveTheme, RAIL_KEY, THEME_KEY, THEME_PREFS, type ThemePref } from "../../src/lib/theme";
import { Icon } from "./Icon";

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
