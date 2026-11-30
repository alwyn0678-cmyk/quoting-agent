/**
 * Unsaved edits (dashboard Stage 4): a form with edits not yet saved (Settings) registers itself here, and anything that
 * would take the reviewer to another page — the command palette, a link in the sidebar, closing or reloading the tab —
 * asks first. One registry per browser tab; pure logic, tested in unsaved.test.ts; the browser side is
 * app/components/UnsavedGuard.tsx.
 */

const dirty = new Set<string>();

/** A form says whether it holds edits not yet saved (its own id: each form clears only its own). */
export function setUnsaved(id: string, on: boolean): void {
  if (on) dirty.add(id);
  else dirty.delete(id);
}

export function hasUnsaved(): boolean {
  return dirty.size > 0;
}

/** A form holds unsaved edits when it may be edited and its draft (as JSON) differs from the one last saved or opened. */
export function isDirty(current: string, saved: string, editable: boolean): boolean {
  return editable && current !== saved;
}

/** The saved draft after the save action answers: the submitted one once a save succeeded, else unchanged. */
export function savedAfter(saved: string, answer: { status: string }, submitted: string | null): string {
  return answer.status === "saved" && submitted !== null ? submitted : saved;
}

export const LEAVE_PROMPT ="You have unsaved changes in Settings. Leave this page and discard them?";

/** True when nothing is unsaved, or the reviewer confirms leaving. */
export function mayLeave(confirm: (message: string) => boolean): boolean {
  return !hasUnsaved() || confirm(LEAVE_PROMPT);
}

// ── the browser's Back button ────────────────────────────────────────────────────────────────────────────────────
// While a form holds unsaved edits, a guard entry (the same URL, the router's own state kept) sits on top of the page's
// history entry, so Back first lands on the page itself — where it can be asked about. Cancel re-arms the guard; OK
// steps back past the page. Saving or undoing the edit spends the guard entry in place (no entry added or lost).
export const GUARD_KEY = "qaUnsavedGuard";
const guardOf = (state: unknown): unknown => (typeof state === "object" && state !== null ? (state as Record<string, unknown>)[GUARD_KEY] : undefined);

/** When edits become unsaved: push a guard entry, re-arm a spent one in place, or nothing (already armed). */
export function armAction(state: unknown): "push" | "replace" | "none" {
  const g = guardOf(state);
  return g === "armed" ? "none" : g === "spent" ? "replace" : "push";
}

/** When the edits are saved or undone: spend the armed guard entry in place. */
export function disarmAction(state: unknown): "replace" | "none" {
  return guardOf(state) === "armed" ? "replace" : "none";
}

/** Back while edits are unsaved: on the same page, ask (stay or leave); on another page — the browser jumped more than
 *  one entry — it is too late to ask. */
export function backDecision(x: { samePage: boolean; confirmLeave: () => boolean }): "stay" | "leave" | "unguardable" {
  if (!x.samePage) return "unguardable";
  return x.confirmLeave() ? "leave" : "stay";
}

/** A plain click on a link that takes this tab to another page of the app (so unsaved edits would be lost). */
export function leavesPage(
  e: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; defaultPrevented: boolean },
  a: { href: string; target: string; download: boolean },
  here: { origin: string; pathname: string; search: string },
): boolean {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
  if ((a.target && a.target !== "_self") || a.download) return false;
  let to: URL;
  try {
    to = new URL(a.href, here.origin);
  } catch {
    return false;
  }
  if (to.origin !== here.origin) return false;
  return to.pathname !== here.pathname || to.search !== here.search;
}
