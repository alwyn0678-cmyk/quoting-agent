import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { inertOutside, MODAL_SELECTOR, modalOpen, type InertNode } from "./modal.js";

const APP = join(__dirname, "../../app");

describe("modals — one answer to “does a dialog own the keyboard?”", () => {
  it("a dialog with aria-modal=true is open; none is not", () => {
    expect(MODAL_SELECTOR).toBe('[aria-modal="true"]');
    const sheet = { name: "receipt sheet" };
    const root = (...open: unknown[]) => ({ querySelectorAll: (s: string) => (s === '[aria-modal="true"]' ? open : []) });
    expect(modalOpen(root({}))).toBe(true);
    expect(modalOpen(root())).toBe(false);
    // a modal's own handler asks about OTHER modals: its own does not count
    expect(modalOpen(root(sheet), sheet)).toBe(false);
    expect(modalOpen(root(sheet, {}), sheet)).toBe(true);
  });

  it("every page keyboard handler stands down while a modal is open (each window keydown listener asks modalOpen)", () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(f) && !/\.test\./.test(f)) files.push(p);
      }
    };
    walk(APP);
    const listeners = files.filter((f) => /addEventListener\("keydown"/.test(readFileSync(f, "utf8")));
    expect(listeners.length).toBeGreaterThanOrEqual(5);
    for (const f of listeners) expect(readFileSync(f, "utf8"), f).toMatch(/modalOpen\(/);
  });
});

/** A tiny element tree: body > app(side, main(list, pane(dialog, dock))), plus a script and an already-inert node. */
function tree() {
  const make = (tagName: string, children: InertNode[] = [], attrs: Record<string, string> = {}): InertNode & { attrs: Record<string, string> } => {
    const node = {
      tagName, attrs, parentElement: null as InertNode | null, children,
      hasAttribute: (n: string) => n in attrs,
      setAttribute: (n: string, v: string) => void (attrs[n] = v),
      removeAttribute: (n: string) => void delete attrs[n],
    };
    for (const c of children) (c as { parentElement: InertNode | null }).parentElement = node;
    return node;
  };
  const dialog = make("SECTION");
  const dock = make("DIV");
  const pane = make("DIV", [dialog, dock]);
  const list = make("DIV");
  const main = make("DIV", [list, pane]);
  const side = make("ASIDE", [], { inert: "" });
  const app = make("DIV", [side, main]);
  const script = make("SCRIPT");
  const body = make("BODY", [app, script]);
  return { body, app, side, main, list, pane, dialog, dock, script };
}

describe("modals — everything outside the open dialog is inert, and only what was changed is restored", () => {
  it("each ancestor's other children become inert; the dialog and its ancestors do not", () => {
    const t = tree();
    const undo = inertOutside(t.dialog, t.body);
    expect(t.dock.hasAttribute("inert")).toBe(true);
    expect(t.list.hasAttribute("inert")).toBe(true);
    expect(t.side.hasAttribute("inert")).toBe(true);
    for (const n of [t.dialog, t.pane, t.main, t.app]) expect(n.hasAttribute("inert")).toBe(false);
    expect(t.script.hasAttribute("inert")).toBe(false); // scripts are left alone
    undo();
    expect(t.dock.hasAttribute("inert")).toBe(false);
    expect(t.list.hasAttribute("inert")).toBe(false);
    expect(t.side.hasAttribute("inert")).toBe(true); // it was inert before: left as it was
  });
  it("a dialog placed straight in <body> (the palette's portal) makes the whole app inert", () => {
    const t = tree();
    const dialog = { tagName: "DIV", parentElement: t.body, children: [], hasAttribute: () => false, setAttribute() {}, removeAttribute() {} } as InertNode;
    (t.body.children as InertNode[]).push(dialog);
    const undo = inertOutside(dialog, t.body);
    expect(t.app.hasAttribute("inert")).toBe(true);
    undo();
    expect(t.app.hasAttribute("inert")).toBe(false);
  });
  it("a live region beside the dialog (the shell's one polite region, portalled to <body>) stays announceable", () => {
    const t = tree();
    const attrs: Record<string, string> = { "aria-live": "polite" };
    const live = {
      tagName: "DIV", parentElement: t.body, children: [], hasAttribute: (n: string) => n in attrs,
      setAttribute: (n: string, v: string) => void (attrs[n] = v), removeAttribute: (n: string) => void delete attrs[n],
    } as InertNode;
    const dialog = { tagName: "DIV", parentElement: t.body, children: [], hasAttribute: () => false, setAttribute() {}, removeAttribute() {} } as InertNode;
    (t.body.children as InertNode[]).push(live, dialog);
    const undo = inertOutside(dialog, t.body);
    expect(t.app.hasAttribute("inert")).toBe(true);
    expect(live.hasAttribute("inert")).toBe(false);
    undo();
  });
});
