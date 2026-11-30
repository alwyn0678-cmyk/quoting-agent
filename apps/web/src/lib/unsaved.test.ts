import { afterEach, describe, expect, it } from "vitest";
import { armAction, backDecision, disarmAction, GUARD_KEY, hasUnsaved, isDirty, LEAVE_PROMPT, leavesPage, mayLeave, savedAfter, setUnsaved } from "./unsaved.js";

describe("unsaved edits — the browser's Back button asks too", () => {
  it("an edit arms a guard entry once (same URL, the router's own state kept); a re-edit re-arms the spent one in place", () => {
    expect(armAction(null)).toBe("push");
    expect(armAction({ __NA: true })).toBe("push");
    expect(armAction({ [GUARD_KEY]: "armed" })).toBe("none");
    expect(armAction({ [GUARD_KEY]: "spent" })).toBe("replace");
  });
  it("saving (or undoing) the edit spends the guard entry in place — no history entry is added or lost", () => {
    expect(disarmAction({ [GUARD_KEY]: "armed" })).toBe("replace");
    expect(disarmAction({ [GUARD_KEY]: "spent" })).toBe("none");
    expect(disarmAction(null)).toBe("none");
  });
  it("Back onto the same page asks: Cancel stays (and re-arms), OK leaves; a jump to another page cannot be asked about", () => {
    let asked = 0;
    expect(backDecision({ samePage: true, confirmLeave: () => (asked++, false) })).toBe("stay");
    expect(backDecision({ samePage: true, confirmLeave: () => (asked++, true) })).toBe("leave");
    expect(backDecision({ samePage: false, confirmLeave: () => (asked++, true) })).toBe("unguardable");
    expect(asked).toBe(2);
  });
});

describe("unsaved edits — when the Settings form holds some", () => {
  const opened = JSON.stringify({ quote_currency: "EUR", time_zone: "Europe/Amsterdam" });
  const edited = JSON.stringify({ quote_currency: "USD", time_zone: "Europe/Amsterdam" });
  it("a form as opened holds none; an edit does; undoing it does not", () => {
    expect(isDirty(opened, opened, true)).toBe(false);
    expect(isDirty(edited, opened, true)).toBe(true);
    expect(isDirty(JSON.stringify({ quote_currency: "EUR", time_zone: "Europe/Amsterdam" }), opened, true)).toBe(false);
  });
  it("a read-only form (not the owner) never holds unsaved edits", () => {
    expect(isDirty(edited, opened, false)).toBe(false);
  });
  it("a successful save makes the submitted draft the saved one; a refused or invalid save leaves the edits unsaved", () => {
    expect(savedAfter(opened, { status: "saved" }, edited)).toBe(edited);
    expect(savedAfter(opened, { status: "refused" }, edited)).toBe(opened);
    expect(savedAfter(opened, { status: "invalid" }, edited)).toBe(opened);
    expect(savedAfter(opened, { status: "saved" }, null)).toBe(opened);
  });
});

afterEach(() => {
  setUnsaved("settings", false);
  setUnsaved("other", false);
});

describe("unsaved edits — nothing leaves the page without asking", () => {
  it("with nothing unsaved, leaving is not asked about", () => {
    let asked = 0;
    expect(mayLeave(() => (asked++, false))).toBe(true);
    expect(asked).toBe(0);
  });
  it("with Settings edited and not saved, leaving asks; Cancel stays, OK leaves", () => {
    setUnsaved("settings", true);
    expect(hasUnsaved()).toBe(true);
    const prompts: string[] = [];
    expect(mayLeave((m) => (prompts.push(m), false))).toBe(false);
    expect(mayLeave(() => true)).toBe(true);
    expect(prompts).toEqual([LEAVE_PROMPT]);
    expect(LEAVE_PROMPT).toMatch(/unsaved/i);
  });
  it("saving (or undoing the edit) clears it; each form clears only its own", () => {
    setUnsaved("settings", true);
    setUnsaved("other", true);
    setUnsaved("settings", false);
    expect(hasUnsaved()).toBe(true);
    setUnsaved("other", false);
    expect(hasUnsaved()).toBe(false);
  });

  const here = { origin: "http://127.0.0.1:4300", pathname: "/settings", search: "" };
  const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
  it("a plain click on a link to another page of the app leaves it (the sidebar, a result)", () => {
    expect(leavesPage(click, { href: "http://127.0.0.1:4300/inbox", target: "", download: false }, here)).toBe(true);
    expect(leavesPage(click, { href: "http://127.0.0.1:4300/settings?x=1", target: "", download: false }, here)).toBe(true);
  });
  it("a link to the same page, a new tab, a download, another site's link or a modified click does not", () => {
    expect(leavesPage(click, { href: "http://127.0.0.1:4300/settings#history", target: "", download: false }, here)).toBe(false);
    expect(leavesPage(click, { href: "http://127.0.0.1:4300/inbox", target: "_blank", download: false }, here)).toBe(false);
    expect(leavesPage(click, { href: "http://127.0.0.1:4300/file.csv", target: "", download: true }, here)).toBe(false);
    expect(leavesPage(click, { href: "https://example.com/", target: "", download: false }, here)).toBe(false);
    expect(leavesPage({ ...click, metaKey: true }, { href: "http://127.0.0.1:4300/inbox", target: "", download: false }, here)).toBe(false);
    expect(leavesPage({ ...click, button: 1 }, { href: "http://127.0.0.1:4300/inbox", target: "", download: false }, here)).toBe(false);
    expect(leavesPage({ ...click, defaultPrevented: true }, { href: "http://127.0.0.1:4300/inbox", target: "", download: false }, here)).toBe(false);
  });
});
