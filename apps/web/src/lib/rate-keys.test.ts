import { describe, it, expect } from "vitest";
import { activateOnKey, activateButton, focusPlace, type ActivateContext, type KeyEvent } from "./rate-keys.js";

const cmdEnter: KeyEvent = { key: "Enter", metaKey: true, ctrlKey: false, altKey: false, repeat: false };
const ready: ActivateContext = { canAct: true, allowed: true, pending: false, focus: "page", modalOpen: false };

describe("Stage 4 review fix — ⌘↵ never acts behind a modal", () => {
  it("with the ⌘K palette (any aria-modal dialog) open, ⌘↵ does not activate", () => {
    expect(activateOnKey(cmdEnter, { ...ready, modalOpen: true })).toBe(false);
    expect(activateOnKey(cmdEnter, { ...ready, modalOpen: true, focus: "activate-form" })).toBe(false);
  });
});

describe("Stage 2 review fix — ⌘↵ activates only from the review, once", () => {
  it("activates from the page or from inside the activate form", () => {
    expect(activateOnKey(cmdEnter, ready)).toBe(true);
    expect(activateOnKey({ ...cmdEnter, metaKey: false, ctrlKey: true }, { ...ready, focus: "activate-form" })).toBe(true);
  });

  it("never from inside another form — typing a rejection reason and pressing ⌘↵ must not activate", () => {
    expect(activateOnKey(cmdEnter, { ...ready, focus: "other-form" })).toBe(false);
  });

  it("ignores a held key (auto-repeat), and does nothing while an activation is being submitted", () => {
    expect(activateOnKey({ ...cmdEnter, repeat: true }, ready)).toBe(false);
    expect(activateOnKey(cmdEnter, { ...ready, pending: true })).toBe(false);
  });

  it("does nothing when activation is not allowed or the role cannot act, or for other keys", () => {
    expect(activateOnKey(cmdEnter, { ...ready, allowed: false })).toBe(false);
    expect(activateOnKey(cmdEnter, { ...ready, canAct: false })).toBe(false);
    expect(activateOnKey({ ...cmdEnter, metaKey: false }, ready)).toBe(false);
    expect(activateOnKey({ ...cmdEnter, altKey: true }, ready)).toBe(false);
  });

  it("places focus: outside any form, inside the activate form, or inside another form (the reject textarea's)", () => {
    const el = (form: string | null) => ({ closest: (sel: string) => (sel === "form" && form ? { id: form } : null) });
    expect(focusPlace(el(null), "activate-form")).toBe("page");
    expect(focusPlace(el("activate-form"), "activate-form")).toBe("activate-form");
    expect(focusPlace(el("reject-form"), "activate-form")).toBe("other-form");
    expect(focusPlace(null, "activate-form")).toBe("page");
  });
});

describe("Stage 2 review fix — Activate is disabled while an activation is pending (button and phone bar alike)", () => {
  it("is enabled only when allowed and nothing is being submitted, and says so while it is", () => {
    expect(activateButton(true, false)).toEqual({ disabled: false, label: "Activate import", busy: false });
    expect(activateButton(true, true)).toEqual({ disabled: true, label: "Activating…", busy: true });
    expect(activateButton(false, false)).toEqual({ disabled: true, label: "Activate import", busy: false });
  });
});
