import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { DemoIndex, DemoTrace, TerminalRecording } from "./data/types";
import { Home } from "./App";
import { copyText } from "./commands";
import { setupCommands } from "./site";

/** The run's figures, from the committed data. */
const index = (import.meta.glob("../public/data/index.json", { eager: true, import: "default" }) as Record<string, DemoIndex>)["../public/data/index.json"]!;
const m22 = (import.meta.glob("../public/data/traces/m22-linkport-injection-nl.json", { eager: true, import: "default" }) as Record<string, DemoTrace>)["../public/data/traces/m22-linkport-injection-nl.json"]!;
const rec = (import.meta.glob("../public/data/terminal/m29.json", { eager: true, import: "default" }) as Record<string, TerminalRecording>)["../public/data/terminal/m29.json"]!;

/** What the stubs report: the reader's motion preference, and whether elements are in view. */
const env = { reduce: false, inView: true };
let clipboard: string | null = null;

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

const home = <Home index={index} trace={m22} terminal={{ state: "ready", value: rec }} />;

/**
 * Motion check (part of `npm run smoke`): the home page in a DOM (happy-dom) with a stubbed matchMedia and
 * IntersectionObserver. Its only motion is a reveal: under reduced motion every section shows at once; with
 * motion allowed a section waits until it is in view (so the reduced case does not pass by accident). Nothing
 * plays, types or counts: the page's text is the same at once and a while later. The copy button puts exactly
 * the commands on the clipboard and says so once.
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
  const copied = await mount(home, 30, (el) => ({ status: el.querySelector('[role="status"]')?.textContent ?? "", button: el.querySelector(".copy")?.textContent ?? "" }), async (el) => {
    el.querySelector<HTMLButtonElement>(".copy")?.click();
    await wait(0);
  });
  expect(copied.first.status === "", "copy: the status is quiet before a copy");
  expect(clipboard === copyText(setupCommands(), rec), `copy: the clipboard holds exactly the commands (${JSON.stringify(clipboard)})`);
  expect(copied.later.status !== "" && copied.later.button.startsWith("Copied"), `copy: the button and the status say it copied (${JSON.stringify(copied.later)})`);

  if (failures.length > 0) throw new Error(`motion: ${failures.length} failure(s):\n  ${failures.join("\n  ")}`);
  console.log("motion: under reduced motion every section shows at once; with motion allowed a section waits to be in view; nothing plays, types or counts; copy puts exactly the commands on the clipboard");
}
