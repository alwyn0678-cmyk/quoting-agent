/**
 * The rate-import review's activation key and button (pure — ReviewState and ReviewParts wire them to the page).
 * ⌘↵ / Ctrl+↵ activates only from the review itself (focus outside any form, or inside the activate form) — never
 * while typing in another form, such as the rejection reason — never on a held key's repeat, and never while an
 * activation is already being submitted.
 */

export interface KeyEvent {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  repeat: boolean;
}

/** Where focus is when the key is pressed. */
export type FocusPlace = "page" | "activate-form" | "other-form";

export interface ActivateContext {
  canAct: boolean;
  allowed: boolean;
  /** An activation is already being submitted. */
  pending: boolean;
  focus: FocusPlace;
  /** A modal dialog owns the keyboard (modal.ts — the ⌘K palette): nothing activates behind it. */
  modalOpen: boolean;
}

/** Whether ⌘↵ / Ctrl+↵ activates. */
export function activateOnKey(e: KeyEvent, ctx: ActivateContext): boolean {
  if (ctx.modalOpen) return false;
  if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || e.altKey || e.repeat) return false;
  if (ctx.focus === "other-form") return false;
  return ctx.canAct && ctx.allowed && !ctx.pending;
}

/** The focused element's place: inside the activate form, inside any other form, or neither. */
export function focusPlace(el: { closest(sel: string): { id?: string } | null } | null, activateFormId: string): FocusPlace {
  const form = el?.closest("form") ?? null;
  if (!form) return "page";
  return form.id === activateFormId ? "activate-form" : "other-form";
}

/** The Activate button's state — the same for the card's button and the phone bar's. */
export function activateButton(allowed: boolean, pending: boolean): { disabled: boolean; label: string; busy: boolean } {
  return { disabled: !allowed || pending, label: pending ? "Activating…" : "Activate import", busy: pending };
}
