import { describe, expect, it } from "vitest";
import { NAV } from "./nav.js";
import { matchCommands, openKey, PALETTE_COMMANDS, paletteGroups, paletteKeyAction } from "./palette.js";
import { parseSearch } from "./search.js";

const key = (k: string, over: Partial<Parameters<typeof openKey>[0]> = {}) => ({
  key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, inEditable: false, inPalette: false, isComposing: false, ...over,
});

describe("palette — opening: ⌘K or / on every page, never a key taken from a text field but the palette's own", () => {
  it("/ and ⌘K (Ctrl+K) open it from the page", () => {
    expect(openKey(key("/"), false)).toBe("open");
    expect(openKey(key("k", { metaKey: true }), false)).toBe("open");
    expect(openKey(key("K", { ctrlKey: true }), false)).toBe("open");
  });
  it("in another text field (a Settings input, the list's filter) both are that field's: / is typed, ⌘K is left alone", () => {
    expect(openKey(key("/", { inEditable: true }), false)).toBeNull();
    expect(openKey(key("k", { metaKey: true, inEditable: true }), false)).toBeNull();
  });
  it("in the palette's own input, / is typed and ⌘K closes it", () => {
    expect(openKey(key("/", { inEditable: true, inPalette: true }), true)).toBeNull();
    expect(openKey(key("k", { metaKey: true, inEditable: true, inPalette: true }), true)).toBe("close");
  });
  it("other keys, modified keys and an IME composition do nothing", () => {
    expect(openKey(key("j"), false)).toBeNull();
    expect(openKey(key("k", { metaKey: true, altKey: true }), false)).toBeNull();
    expect(openKey(key("/", { isComposing: true }), false)).toBeNull();
    expect(openKey(key("a"), false)).toBeNull();
  });
});

describe("palette — inside: arrows move (and wrap), Enter opens, Esc closes; nothing else is taken from the input", () => {
  const state = { count: 4, active: 0 };
  it("arrows move through the items and wrap at the ends", () => {
    expect(paletteKeyAction(key("ArrowDown"), state)).toEqual({ type: "move", to: 1 });
    expect(paletteKeyAction(key("ArrowUp"), state)).toEqual({ type: "move", to: 3 });
    expect(paletteKeyAction(key("ArrowDown"), { count: 4, active: 3 })).toEqual({ type: "move", to: 0 });
  });
  it("Enter opens the active item; Esc closes; with no items Enter and the arrows do nothing", () => {
    expect(paletteKeyAction(key("Enter"), { count: 4, active: 2 })).toEqual({ type: "choose", index: 2 });
    expect(paletteKeyAction(key("Escape"), state)).toEqual({ type: "close" });
    expect(paletteKeyAction(key("Enter"), { count: 0, active: 0 })).toBeNull();
    expect(paletteKeyAction(key("ArrowDown"), { count: 0, active: 0 })).toBeNull();
  });
  it("letters, Home/End, Tab and a composing IME stay with the input", () => {
    for (const k of ["j", "k", "/", "Home", "End", "Tab", "a"]) expect(paletteKeyAction(key(k), state), k).toBeNull();
    expect(paletteKeyAction(key("Enter", { isComposing: true }), state)).toBeNull();
  });
});

describe("palette — commands and groups", () => {
  it("one Go to command per page of the navigation (Inbox, Overview, Rates, Customers, Settings among them)", () => {
    const pages = NAV.flatMap((s) => s.items);
    expect(PALETTE_COMMANDS.map((c) => c.href)).toEqual(pages.map((p) => p.href));
    for (const label of ["Go to Inbox", "Go to Overview", "Go to Rates", "Go to Customers", "Go to Settings"]) {
      expect(PALETTE_COMMANDS.map((c) => c.label)).toContain(label);
    }
  });
  it("a command matches when its name holds every word typed (case and accents aside)", () => {
    expect(matchCommands(PALETTE_COMMANDS, "").length).toBe(PALETTE_COMMANDS.length);
    expect(matchCommands(PALETTE_COMMANDS, "cust").map((c) => c.label)).toEqual(["Go to Customers"]);
    expect(matchCommands(PALETTE_COMMANDS, "GO SET").map((c) => c.label)).toEqual(["Go to Settings"]);
    expect(matchCommands(PALETTE_COMMANDS, "rotterdam")).toEqual([]);
  });
  it("groups: Go to first, then customers, requests and quotes; empty groups are left out; the order is the keyboard's", () => {
    const results = parseSearch({
      results: [
        { type: "customer", id: "7f0da4d2d19e78ed57e07f9f61e86546", title: "Inbox Imports", subtitle: "inbox@imports.example", snippet: null, field: "sender", at: "2026-11-27T12:00:00Z", count: 1 },
        { type: "quote", id: "0c440000-0000-4000-8000-0000000000a1", title: "Inbox", subtitle: "a@b.example", snippet: null, field: "subject", at: "2026-11-27T12:00:00Z",
          status: "awaiting_review", archived: false, lane: null, mode: null, total_minor: "1", currency: "EUR" },
      ],
    })!;
    const groups = paletteGroups("inbox", matchCommands(PALETTE_COMMANDS, "inbox"), results);
    expect(groups.map((g) => [g.label, g.items.length])).toEqual([["Go to", 1], ["Customers", 1], ["Quotes", 1]]);
    expect(paletteGroups("", PALETTE_COMMANDS, []).map((g) => g.label)).toEqual(["Go to"]);
  });
});
