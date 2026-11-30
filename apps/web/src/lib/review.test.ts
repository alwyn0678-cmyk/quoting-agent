import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  APPROVE_FORM_ID, approvable, displayOrder, isPlainClick, reviewKeyAction, type ReviewKeyState, filterCounts, groupRows, keyIntent, matchSearch, moveSelection, laneCodes, optionTags, parseFilter, reviewHref, senderName, type KeyInput, type ListRow,
} from "./review.js";

const APP = join(__dirname, "../../app");

describe("quotation labels — Lowest / Fastest, derived from the figures", () => {
  const o = (minor: string, transit: number | null, currency = "EUR") => ({ total_minor: minor, currency, transit_days: transit });

  it("m22: Aurora is lowest, Northwind fastest, Meridian neither", () => {
    expect(optionTags([o("363853", 36), o("500562", 33), o("538594", 34)])).toEqual([["Lowest"], ["Fastest"], []]);
  });

  it("one option is neither lowest nor fastest of anything", () => {
    expect(optionTags([o("100", 10)])).toEqual([[]]);
  });

  it("the same option can be both; ties share a label; all-equal figures give no label", () => {
    expect(optionTags([o("100", 10), o("200", 20)])).toEqual([["Lowest", "Fastest"], []]);
    expect(optionTags([o("100", 12), o("100", 12), o("300", 30)])).toEqual([["Lowest", "Fastest"], ["Lowest", "Fastest"], []]);
    expect(optionTags([o("100", 12), o("100", 12)])).toEqual([[], []]);
  });

  it("compares exact minor units, never floats (and never across currencies)", () => {
    expect(optionTags([o("900719925474099300", null), o("900719925474099299", null)])).toEqual([[], ["Lowest"]]);
    expect(optionTags([o("100", null, "EUR"), o("50", null, "USD")])).toEqual([[], []]);
  });

  it("unknown transit days are not compared; fewer than two known gives no Fastest", () => {
    expect(optionTags([o("100", null), o("200", 5)])).toEqual([["Lowest"], []]);
    expect(optionTags([o("100", null), o("200", 5), o("300", 7)])).toEqual([["Lowest"], ["Fastest"], []]);
  });
});

describe("keyboard — J/K, A, R, Esc, / and ⌘K", () => {
  const k = (key: string, more: Partial<KeyInput> = {}): KeyInput => ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, inEditable: false, ...more });
  const ctx = { canApprove: true, hasReceipts: true };

  it("J and K move; A approves; R opens the receipt; Esc closes; / and ⌘K search", () => {
    expect(keyIntent(k("j"), ctx)).toEqual({ kind: "move", delta: 1 });
    expect(keyIntent(k("k"), ctx)).toEqual({ kind: "move", delta: -1 });
    expect(keyIntent(k("a"), ctx)).toEqual({ kind: "approve", formId: APPROVE_FORM_ID });
    expect(keyIntent(k("r"), ctx)).toEqual({ kind: "receipt" });
    expect(keyIntent(k("Escape"), ctx)).toEqual({ kind: "escape" });
    expect(keyIntent(k("/"), ctx)).toEqual({ kind: "search" });
    expect(keyIntent(k("k", { metaKey: true }), ctx)).toEqual({ kind: "search" });
    expect(keyIntent(k("K", { ctrlKey: true }), ctx)).toEqual({ kind: "search" });
  });

  it("A does nothing where there is no approve control (a viewer, or nothing approvable)", () => {
    expect(keyIntent(k("a"), { canApprove: false, hasReceipts: true })).toBeNull();
    expect(keyIntent(k("r"), { canApprove: true, hasReceipts: false })).toBeNull();
  });

  it("typing in a field is never a shortcut — except Esc and ⌘K; browser chords are left alone", () => {
    for (const key of ["j", "k", "a", "r", "/"]) expect(keyIntent(k(key, { inEditable: true }), ctx), key).toBeNull();
    expect(keyIntent(k("Escape", { inEditable: true }), ctx)).toEqual({ kind: "escape" });
    // ⌘K is the search box's own shortcut inside it; in any other field (a settings form) it is that field's
    expect(keyIntent(k("k", { inEditable: true, inSearch: true, metaKey: true }), ctx)).toEqual({ kind: "search" });
    expect(keyIntent(k("k", { inEditable: true, metaKey: true }), ctx)).toBeNull();
    for (const mod of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }]) expect(keyIntent(k("a", mod), ctx)).toBeNull();
    expect(keyIntent(k("a", { isComposing: true }), ctx)).toBeNull();
  });

  it("approve by key submits the very form the button submits (same server action, same fingerprint)", () => {
    const dock = readFileSync(join(APP, "components/review/SendDock.tsx"), "utf8");
    expect(dock).toMatch(/<form id=\{APPROVE_FORM_ID\} action=\{approveAction\}/);
    expect(dock).toMatch(/name="fingerprint" value=\{r\.approval_fingerprint!?\}/);
    // exactly one approve form; no other component posts approveAction
    expect(dock.match(/action=\{approveAction\}/g)).toHaveLength(1);
    const keys = readFileSync(join(APP, "components/review/ReviewProvider.tsx"), "utf8");
    expect(keys).toMatch(/getElementById\(action\.formId\)/);
    expect(keys).toMatch(/requestSubmit\(\)/);
    // the phone's sticky bar is a second SubmitButton inside the same form (so it too is disabled while pending)
    const form = dock.slice(dock.indexOf("<form id={APPROVE_FORM_ID}"), dock.indexOf("</form>", dock.indexOf("<form id={APPROVE_FORM_ID}")));
    expect(form).toMatch(/className="mbar"/);
    expect(form.match(/<SubmitButton/g)).toHaveLength(2);
    expect(dock).not.toMatch(/form=\{APPROVE_FORM_ID\}/);
  });

  describe("the review screen's key decisions", () => {
    const state = (over: Partial<ReviewKeyState> = {}): ReviewKeyState => ({
      visibleIds: ["a", "b", "c"], activeId: "a", selectedId: "a", canApprove: true, approveFormPresent: true, hasReceipts: true, receiptOpen: false,
      modalOpen: false, ...over,
    });

    it("A submits the approve form on screen — the one the button submits", () => {
      expect(reviewKeyAction(k("a"), state())).toEqual({ type: "submit", formId: APPROVE_FORM_ID });
    });

    it("while a modal owns the keyboard (the ⌘K palette, the receipt sheet), no page key acts: A, J, K, R, Esc, /", () => {
      for (const key of ["a", "j", "k", "r", "Escape", "/"]) {
        expect(reviewKeyAction(k(key), state({ modalOpen: true })), key).toBeNull();
        expect(reviewKeyAction(k(key), state({ modalOpen: true, receiptOpen: true })), key).toBeNull();
      }
      expect(reviewKeyAction(k("a"), state({ modalOpen: false }))).not.toBeNull();
    });

    it("the J-J-A race: A while a move has not rendered yet (the form on screen is the previous request's) does nothing", () => {
      expect(reviewKeyAction(k("j"), state())).toEqual({ type: "navigate", id: "b", focusRow: false });
      expect(reviewKeyAction(k("j"), state({ activeId: "b" }))).toEqual({ type: "navigate", id: "c", focusRow: false });
      expect(reviewKeyAction(k("a"), state({ activeId: "c", selectedId: "a" }))).toBeNull();
      expect(reviewKeyAction(k("a"), state({ activeId: "c", selectedId: "c" }))).toEqual({ type: "submit", formId: APPROVE_FORM_ID });
    });

    it("no approve form on screen: A does nothing, even for a reviewer", () => {
      expect(reviewKeyAction(k("a"), state({ approveFormPresent: false }))).toBeNull();
      expect(reviewKeyAction(k("a"), state({ canApprove: false }))).toBeNull();
    });

    it("a held A (key repeat) never submits; a held J keeps moving", () => {
      expect(reviewKeyAction(k("a", { repeat: true }), state())).toBeNull();
      expect(reviewKeyAction(k("r", { repeat: true }), state())).toBeNull();
      expect(reviewKeyAction(k("j", { repeat: true }), state())).toEqual({ type: "navigate", id: "b", focusRow: false });
    });

    it("J/K with the receipt open close it and put focus on the new row; Esc closes it; R toggles it", () => {
      expect(reviewKeyAction(k("j"), state({ receiptOpen: true }))).toEqual({ type: "navigate", id: "b", focusRow: true });
      expect(reviewKeyAction(k("Escape"), state({ receiptOpen: true }))).toEqual({ type: "closeReceipt" });
      expect(reviewKeyAction(k("Escape"), state())).toBeNull();
      expect(reviewKeyAction(k("r"), state())).toEqual({ type: "toggleReceipt" });
      expect(reviewKeyAction(k("r"), state({ hasReceipts: false }))).toBeNull();
    });

    it("at the ends J/K do nothing; / and ⌘K are the shell's, not the screen's", () => {
      expect(reviewKeyAction(k("k"), state())).toBeNull();
      expect(reviewKeyAction(k("j"), state({ activeId: "c", selectedId: "c" }))).toBeNull();
      expect(reviewKeyAction(k("/"), state())).toBeNull();
    });
  });

  it("approvable: a reviewer, awaiting review, a readable quote, a draft, a recipient and a fingerprint — all six", () => {
    const r = { status: "awaiting_review", quote: { version: 2 as const }, draft: {}, send_to: "a@x.example", approval_fingerprint: "fp" };
    expect(approvable(r, true)).toBe(true);
    expect(approvable(r, false)).toBe(false);
    expect(approvable({ ...r, status: "sending" }, true)).toBe(false);
    expect(approvable({ ...r, quote: null }, true)).toBe(false);
    expect(approvable({ ...r, quote: { version: "unreadable" as const } }, true)).toBe(false);
    expect(approvable({ ...r, draft: null }, true)).toBe(false);
    expect(approvable({ ...r, send_to: null }, true)).toBe(false);
    expect(approvable({ ...r, approval_fingerprint: null }, true)).toBe(false);
  });

  it("only a plain primary click moves the selection; ⌘/Ctrl/Shift/Alt-clicks and other buttons open where the browser says", () => {
    const c = (over = {}) => ({ button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...over });
    expect(isPlainClick(c())).toBe(true);
    for (const over of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }, { button: 2 }]) expect(isPlainClick(c(over)), JSON.stringify(over)).toBe(false);
  });

  it("J/K walk the visible order and stop at the ends; from nothing, J is the first and K the last", () => {
    const ids = ["a", "b", "c"];
    expect(moveSelection(ids, "a", 1)).toBe("b");
    expect(moveSelection(ids, "c", 1)).toBe("c");
    expect(moveSelection(ids, "a", -1)).toBe("a");
    expect(moveSelection(ids, null, 1)).toBe("a");
    expect(moveSelection(ids, null, -1)).toBe("c");
    expect(moveSelection(ids, "gone", 1)).toBe("a");
    expect(moveSelection([], null, 1)).toBeNull();
  });
});

describe("the request list", () => {
  const row = (id: string, status: string, more: Partial<ListRow> = {}): ListRow => ({ id, status, flag: false, search: id, ...more });

  it("groups: needs you, escalated, in progress, sent — keeping the loaded order inside each", () => {
    const g = groupRows([row("1", "sent"), row("2", "awaiting_review"), row("3", "escalated"), row("4", "processing"), row("5", "awaiting_review"), row("6", "error"), row("7", "sending")]);
    expect(g.map((x) => [x.key, x.rows.map((r) => r.id)])).toEqual([
      ["needs", ["2", "5"]],
      ["escalated", ["3", "6"]],
      ["progress", ["4", "7"]],
      ["sent", ["1"]],
    ]);
    expect(groupRows([]).length).toBe(0);
  });

  it("J/K and 'N of M' follow the grouped display order, not the loaded order", () => {
    const rows = [row("hannah", "awaiting_review"), row("sam", "sending"), row("bram", "awaiting_review"), row("olivia", "escalated"), row("x", "sent")];
    expect(displayOrder(rows, "").map((r) => r.id)).toEqual(["hannah", "bram", "olivia", "sam", "x"]);
    expect(displayOrder(rows, "bram").map((r) => r.id)).toEqual(["bram"]);
  });

  it("filters are a closed set; anything else is All", () => {
    for (const f of ["all", "awaiting", "escalated", "flagged"]) expect(parseFilter(f)).toBe(f);
    for (const junk of [undefined, "", "sent", "ALL", ["awaiting", "x"]]) expect(parseFilter(junk as never)).toBe(Array.isArray(junk) ? "awaiting" : "all");
  });

  it("filter counts come from the loaded tab's exact counts, never from one page", () => {
    expect(filterCounts({ all: 6, awaiting: 5, escalated: 1, flagged: 1 }).map((f) => [f.key, f.label, f.count])).toEqual([
      ["all", "All", 6],
      ["awaiting", "Awaiting", 5],
      ["escalated", "Escalated", 1],
      ["flagged", "Flagged", 1],
    ]);
  });

  it("search: every word must occur, case- and accent-insensitive; an empty query keeps every row", () => {
    const rows = [row("1", "x", { search: "Hannah Okafor RFQ: 2x40HC Shanghai - Rotterdam" }), row("2", "x", { search: "inkoop@schaduwhandel.example Offerte Rotterdam" }), row("3", "x", { search: "Joris Bákker Air freight" })];
    expect(matchSearch(rows, "").map((r) => r.id)).toEqual(["1", "2", "3"]);
    expect(matchSearch(rows, "rotterdam").map((r) => r.id)).toEqual(["1", "2"]);
    expect(matchSearch(rows, "ROTTERDAM offerte").map((r) => r.id)).toEqual(["2"]);
    expect(matchSearch(rows, "bakker").map((r) => r.id)).toEqual(["3"]);
    expect(matchSearch(rows, "  ").map((r) => r.id)).toEqual(["1", "2", "3"]);
  });

  it("a row's lane: both codes when the route names them, else the route as written", () => {
    expect(laneCodes("Shanghai (CNSHA) → Rotterdam (NLRTM)")).toBe("CNSHA → NLRTM");
    expect(laneCodes("Amsterdam (AMS) → New York (JFK)")).toBe("AMS → JFK");
    expect(laneCodes("Venlo → Frankfurt am Main, door to door")).toBe("Venlo → Frankfurt am Main, door to door");
    expect(laneCodes("Shanghai (CNSHA) → Europe")).toBe("Shanghai (CNSHA) → Europe");
  });

  it("links keep the selection, the filter (All is the default) and the list position", () => {
    expect(reviewHref("/", {})).toBe("/");
    expect(reviewHref("/", { sel: "id1" })).toBe("/?sel=id1");
    expect(reviewHref("/quotes", { sel: "id1", f: "awaiting", after: "2026-01-01T00:00:00Z_x", page: 1 })).toBe("/quotes?sel=id1&f=awaiting&after=2026-01-01T00%3A00%3A00Z_x&page=2");
    expect(reviewHref("/", { f: "all", page: 0 })).toBe("/");
  });

  it("the sender's display name when there is one, else the address", () => {
    expect(senderName("Hannah Okafor <hannah@okafor.example>")).toBe("Hannah Okafor");
    expect(senderName('"Okafor, Hannah" <hannah@okafor.example>')).toBe("Okafor, Hannah");
    expect(senderName("inkoop@schaduwhandel.example")).toBe("inkoop@schaduwhandel.example");
    expect(senderName("<only@addr.example>")).toBe("only@addr.example");
    expect(senderName(null)).toBe("(unknown sender)");
  });
});
