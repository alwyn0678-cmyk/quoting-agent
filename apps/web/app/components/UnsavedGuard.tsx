"use client";

import { useEffect, useRef } from "react";
import { armAction, backDecision, disarmAction, GUARD_KEY, hasUnsaved, leavesPage, mayLeave, setUnsaved } from "../../src/lib/unsaved";

/** The page's history entry with the guard set (the router's own state kept, so a restore of it is still the router's). */
function guardEntry(value: "armed" | "spent", how: "push" | "replace"): void {
  const state = { ...(typeof history.state === "object" && history.state !== null ? history.state : {}), [GUARD_KEY]: value };
  if (how === "push") history.pushState(state, "", location.href);
  else history.replaceState(state, "", location.href);
}

/**
 * A form with edits not yet saved: registered (the command palette and links ask before they navigate); while it has
 * any, closing or reloading the tab asks (the browser's own prompt), and so does Back — a guard entry on top of the page
 * (unsaved.ts) makes Back land on the page first, where it can ask: Cancel stays with the edit, OK leaves.
 */
export function useUnsavedGuard(id: string, dirty: boolean): void {
  // declared first, so on unmount its cleanup runs before the guard's: leaving the page never touches history
  const unmounting = useRef(false);
  useEffect(() => () => void (unmounting.current = true), []);
  useEffect(() => {
    setUnsaved(id, dirty);
    if (!dirty) return;
    const page = location.pathname + location.search;
    const arm = () => {
      const a = armAction(history.state);
      if (a !== "none") guardEntry("armed", a);
    };
    arm();
    let leaving = false;
    const onPop = () => {
      if (leaving) return;
      const d = backDecision({ samePage: location.pathname + location.search === page, confirmLeave: () => mayLeave((m) => window.confirm(m)) });
      if (d === "stay") arm();
      else if (d === "leave") {
        leaving = true;
        setUnsaved(id, false);
        history.back();
      }
      // "unguardable": the browser jumped past the page in one step (its history menu) — too late to ask (TRIAL.md)
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("popstate", onPop);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("beforeunload", onBeforeUnload);
      setUnsaved(id, false);
      // saved or undone (still on the page): spend the guard entry in place
      if (!unmounting.current && !leaving && disarmAction(history.state) === "replace") guardEntry("spent", "replace");
    };
  }, [id, dirty]);
}

/** In the shell: a plain click on a link to another page (the sidebar, a list row) asks first while a form holds unsaved
 *  edits; Cancel keeps the page and the edits. */
export function UnsavedLinkGuard() {
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (!hasUnsaved()) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || !leavesPage(e, { href: a.href, target: a.target, download: a.hasAttribute("download") }, window.location)) return;
      if (!mayLeave((m) => window.confirm(m))) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
  return null;
}
