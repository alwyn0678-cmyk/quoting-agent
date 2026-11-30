import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { DemoIndex, DemoTrace, TerminalRecording } from "./data/types";
import { COPY_STATUS, Home } from "./App";
import { TopBar } from "./Shell";
import { copyText } from "./commands";
import { setupCommands } from "./site";

/** The run's figures, from the committed data. */
const index = (import.meta.glob("../public/data/index.json", { eager: true, import: "default" }) as Record<string, DemoIndex>)["../public/data/index.json"]!;
const hero = (import.meta.glob("../public/data/traces/07-prompt-injection-ignore-instructions.json", { eager: true, import: "default" }) as Record<string, DemoTrace>)["../public/data/traces/07-prompt-injection-ignore-instructions.json"]!;
const rec = (import.meta.glob("../public/data/terminal/m29.json", { eager: true, import: "default" }) as Record<string, TerminalRecording>)["../public/data/terminal/m29.json"]!;

/** What the stubs report: the reader's motion preference, and whether elements are in view. */
const env = { reduce: false, inView: true };
let clipboard: string | null = null;
let failClipboard = false;

function stubBrowser() {
  const mq = (query: string) => ({
    matches: query.includes("prefers-reduced-motion: reduce") ? env.reduce : false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  });
  Object.defineProperty(window, "matchMedia", { configurable: true, value: mq });
  class IO {
    constructor(private cb: (entries: { target: Element; isIntersecting: boolean; intersectionRatio: number }[], io: IO) => void) {}
    observe(target: Element) {
      queueMicrotask(() => this.cb([{ target, isIntersecting: env.inView, intersectionRatio: env.inView ? 1 : 0 }], this));
    }
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  Object.defineProperty(window, "IntersectionObserver", { configurable: true, value: IO });
  Object.defineProperty(globalThis, "IntersectionObserver", { configurable: true, value: IO });
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (t: string) => {
        if (failClipboard) throw new Error("denied");
        clipboard = t;
      },
    },
  });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
}

const failures: string[] = [];
const expect = (ok: boolean, what: string) => {
  if (!ok) failures.push(what);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Mount, read at once, let `ms` of real time pass (timers and observers fire), read again, unmount. */
async function mount<T>(node: ReactNode, ms: number, read: (el: HTMLElement) => T, poke?: (el: HTMLElement) => Promise<void> | void): Promise<{ first: T; later: T }> {
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  await act(async () => root.render(node));
  const first = read(el);
  if (poke) await act(async () => poke(el));
  await act(async () => wait(ms));
  const later = read(el);
  await act(async () => root.unmount());
  el.remove();
  return { first, later };
}

const home = <Home index={index} trace={hero} terminal={{ state: "ready", value: rec }} />;

/**
 * Motion check (part of `npm run smoke`): the home page in a DOM (happy-dom) with a stubbed matchMedia and
 * IntersectionObserver. Its only motion is a reveal: under reduced motion every section shows at once; with
 * motion allowed a section waits until it is in view (so the reduced case does not pass by accident). Nothing
 * plays, types or counts: the page's text is the same at once and a while later. The copy button puts exactly
 * the commands on the clipboard and says so once, or says the copy failed and how to copy instead. The phone menu
 * closes on Escape (focus back on its button), when focus leaves it, and on a click outside it.
 */
export async function runMotionChecks() {
  stubBrowser();
  const read = (el: HTMLElement) => ({
    total: el.querySelectorAll("[data-reveal]").length,
    revealed: el.querySelectorAll('[data-reveal][data-revealed="true"]').length,
    text: el.textContent ?? "",
  });

  for (const reduce of [true, false]) {
    env.reduce = reduce;
    env.inView = false;
    const away = await mount(home, 50, read);
    expect(away.later.total > 8, `the home page has its reveals (${away.later.total})`);
    if (reduce) expect(away.later.revealed === away.later.total, `reduced motion: every section shows at once, in view or not (${away.later.revealed} of ${away.later.total})`);
    else expect(away.later.revealed === 0, `motion allowed: a section out of view waits for its reveal (${away.later.revealed} of ${away.later.total} shown)`);

    env.inView = true;
    const seen = await mount(home, 1200, read);
    expect(seen.later.revealed === seen.later.total, `${reduce ? "reduced motion" : "motion allowed"}: every section in view is shown`);
    expect(seen.first.text === seen.later.text, `${reduce ? "reduced motion" : "motion allowed"}: nothing on the page plays, types or counts`);
  }

  clipboard = null;
  const copyRead = (el: HTMLElement) => ({ status: el.querySelector('[role="status"]')?.textContent ?? "", button: el.querySelector(".copy")?.textContent ?? "" });
  const clickCopy = async (el: HTMLElement) => {
    el.querySelector<HTMLButtonElement>(".copy")?.click();
    await wait(0);
  };
  const copied = await mount(home, 30, copyRead, clickCopy);
  expect(copied.first.status === "", "copy: the status is quiet before a copy");
  expect(clipboard === copyText(setupCommands(), rec), `copy: the clipboard holds exactly the commands (${JSON.stringify(clipboard)})`);
  expect(copied.later.status === COPY_STATUS.copied && copied.later.button.startsWith("Copied"), `copy: the button and the status say it copied (${JSON.stringify(copied.later)})`);
  // A clipboard that refuses: the status says so, and how to copy instead; the button never claims a copy.
  failClipboard = true;
  const refused = await mount(home, 30, copyRead, clickCopy);
  failClipboard = false;
  expect(refused.later.status === "Copy failed — select the commands to copy." && !refused.later.button.startsWith("Copied"), `copy: a refused copy is announced (${JSON.stringify(refused.later)})`);

  // The phone menu closes on Escape (focus back on its button), when focus leaves it, and on a click outside it;
  // a click inside leaves it open.
  const menu = await mount(<TopBar page="home" />, 0, (el) => el, async (el) => {
    const d = el.querySelector<HTMLDetailsElement>("details.menu")!;
    const summary = d.querySelector("summary")!;
    const inside = d.querySelector<HTMLElement>(".menu-panel a")!;
    const outside = el.querySelector<HTMLElement>(".brand")!;
    const states: Record<string, boolean | string> = {};
    d.open = true;
    inside.focus();
    document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await wait(0);
    states.escape = d.open;
    states.refocus = document.activeElement === summary ? "summary" : String(document.activeElement?.tagName);
    d.open = true;
    inside.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true, relatedTarget: d.querySelectorAll<HTMLElement>(".menu-panel a")[1]! }));
    states.focusInside = d.open;
    inside.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true, relatedTarget: outside }));
    states.focusOut = d.open;
    d.open = true;
    inside.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true }));
    states.clickInside = d.open;
    document.body.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true }));
    states.clickOutside = d.open;
    el.dataset.states = JSON.stringify(states);
  });
  const s = JSON.parse(menu.later.dataset.states ?? "{}") as Record<string, boolean | string>;
  expect(s.escape === false && s.refocus === "summary", `menu: Escape closes it and returns focus to its button (${JSON.stringify(s)})`);
  expect(s.focusInside === true && s.focusOut === false, `menu: focus moving inside keeps it open, leaving closes it (${JSON.stringify(s)})`);
  expect(s.clickInside === true && s.clickOutside === false, `menu: a click inside keeps it open, outside closes it (${JSON.stringify(s)})`);

  if (failures.length > 0) throw new Error(`motion: ${failures.length} failure(s):\n  ${failures.join("\n  ")}`);
  console.log("motion: under reduced motion every section shows at once; with motion allowed a section waits to be in view; nothing plays, types or counts; copy puts exactly the commands on the clipboard and a refused copy is announced; the phone menu closes on Escape, focus leaving and an outside click");
}
