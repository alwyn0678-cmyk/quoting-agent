import { act, useRef, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { DemoIndex, DemoTrace, TerminalRecording } from "./data/types";
import { HeroReplay, Pipeline } from "./App";
import { Terminal } from "./Terminal";
import { heroFacts } from "./beats";
import { useGlow, useReveal } from "./motion";
import { HERO_EXAMPLE } from "./site";

/** The run's figures, from the committed data. */
const index = (import.meta.glob("../public/data/index.json", { eager: true, import: "default" }) as Record<string, DemoIndex>)["../public/data/index.json"]!;
const m22 = (import.meta.glob("../public/data/traces/m22-linkport-injection-nl.json", { eager: true, import: "default" }) as Record<string, DemoTrace>)["../public/data/traces/m22-linkport-injection-nl.json"]!;
const rec = (import.meta.glob("../public/data/terminal/m29.json", { eager: true, import: "default" }) as Record<string, TerminalRecording>)["../public/data/terminal/m29.json"]!;

/** What the stubs report: the reader's motion preference, a fine pointer, and whether elements are in view. */
const env = { reduce: false, fine: true, inView: true };

function stubBrowser() {
  const mq = (query: string) => ({
    matches: query.includes("prefers-reduced-motion: reduce") ? env.reduce : query.includes("pointer: fine") ? env.fine : false,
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
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
}

const failures: string[] = [];
const expect = (ok: boolean, what: string) => {
  if (!ok) failures.push(what);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Mount, let `ms` of real time pass (timers and observers fire), read the DOM, unmount. */
async function after<T>(node: ReactNode, ms: number, read: (el: HTMLElement) => T, poke?: (el: HTMLElement) => void): Promise<T> {
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  await act(async () => root.render(node));
  if (poke) await act(async () => poke(el));
  await act(async () => wait(ms));
  const out = read(el);
  await act(async () => root.unmount());
  el.remove();
  return out;
}

function Reveal() {
  const ref = useRef<HTMLDivElement>(null);
  useReveal(ref, []);
  return (
    <div ref={ref}>
      <p data-reveal="">one</p>
      <p data-reveal="">two</p>
    </div>
  );
}

function Glow() {
  const ref = useRef<HTMLDivElement>(null);
  useGlow(ref);
  return <div ref={ref} className="glow" />;
}

export async function runMotionChecks() {
  stubBrowser();
  const facts = heroFacts(m22);
  if (!facts) throw new Error(`motion: ${HERO_EXAMPLE} has no hero`);
  const playing = (sel: string) => (el: HTMLElement) => el.querySelector<HTMLElement>(sel)?.dataset.playing ?? "missing";
  const hidden = (el: HTMLElement) => el.querySelectorAll('[data-shown="false"]').length;

  for (const reduce of [true, false]) {
    env.reduce = reduce;
    env.inView = true;
    // The hero card autoplays 1 s after it is in view; the pipeline 0.2 s; the terminal 0.15 s.
    const hero = await after(<HeroReplay facts={facts} />, 1250, (el) => ({ playing: playing(".runcard-in")(el), hidden: hidden(el) }));
    const pipe = await after(<Pipeline trace={m22} index={index} />, 450, (el) => ({ playing: playing(".pipeline")(el), hidden: hidden(el) }));
    const term = await after(<Terminal rec={rec} />, 400, (el) => ({ playing: playing(".term-body")(el), last: el.textContent?.includes(rec.output.at(-1)!) ?? false }));
    if (reduce) {
      expect(hero.playing === "false" && hero.hidden === 0, `reduced motion: the hero card stays on its final frame (${JSON.stringify(hero)})`);
      expect(pipe.playing === "false" && pipe.hidden === 0, `reduced motion: the pipeline stays on its final frame (${JSON.stringify(pipe)})`);
      expect(term.playing === "false" && term.last, `reduced motion: the terminal shows every line, typing nothing (${JSON.stringify(term)})`);
    } else {
      expect(hero.playing === "true" && hero.hidden > 0, `motion allowed: the hero card autoplays when in view (${JSON.stringify(hero)})`);
      expect(pipe.playing === "true" && pipe.hidden > 0, `motion allowed: the pipeline autoplays when in view (${JSON.stringify(pipe)})`);
      expect(term.playing === "true", `motion allowed: the terminal types when in view (${JSON.stringify(term)})`);
    }

    // Reveals: nothing in view, so only reduced motion reveals (all of it, at once).
    env.inView = false;
    const revealed = await after(<Reveal />, 50, (el) => el.querySelectorAll('[data-revealed="true"]').length);
    expect(reduce ? revealed === 2 : revealed === 0, `${reduce ? "reduced motion" : "motion allowed"}: reveals (${revealed} of 2 shown before they are in view)`);

    // The glow: a fine pointer moving over the surface lights it, except under reduced motion.
    const lit = await after(
      <Glow />,
      50,
      (el) => el.querySelector<HTMLElement>(".glow")?.dataset.glow ?? "off",
      (el) => {
        el.querySelector(".glow")?.dispatchEvent(new window.PointerEvent("pointermove", { clientX: 10, clientY: 10 }));
      },
    );
    expect(reduce ? lit === "off" : lit === "on", `${reduce ? "reduced motion" : "motion allowed"}: the cursor glow is ${lit}`);
  }
  // Touch (no fine pointer): no glow either way.
  env.reduce = false;
  env.fine = false;
  const touch = await after(
    <Glow />,
    50,
    (el) => el.querySelector<HTMLElement>(".glow")?.dataset.glow ?? "off",
    (el) => {
      el.querySelector(".glow")?.dispatchEvent(new window.PointerEvent("pointermove", { clientX: 10, clientY: 10 }));
    },
  );
  expect(touch === "off", `touch: the cursor glow is ${touch}`);

  if (failures.length > 0) throw new Error(`motion: ${failures.length} failure(s):\n  ${failures.join("\n  ")}`);
  console.log("motion: under reduced motion the hero card, the pipeline and the terminal stay on their final frames, reveals show at once and the glow stays off; with motion allowed they start");
}
