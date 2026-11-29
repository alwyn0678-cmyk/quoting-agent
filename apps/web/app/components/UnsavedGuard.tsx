"use client";

import { useEffect } from "react";
import { hasUnsaved, leavesPage, mayLeave, setUnsaved } from "../../src/lib/unsaved";

/** A form with edits not yet saved: registered (the command palette asks before it navigates) and, while it has any,
 *  closing or reloading the tab asks too (the browser's own prompt). */
export function useUnsavedGuard(id: string, dirty: boolean): void {
  useEffect(() => {
    setUnsaved(id, dirty);
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      setUnsaved(id, false);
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
