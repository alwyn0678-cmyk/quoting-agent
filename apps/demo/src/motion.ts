import { useEffect, type RefObject } from "react";

/** Motion helpers. No animation library: the browser animates CSS; these only set attributes and variables. */

export const reducedMotion = () => typeof window !== "undefined" && (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);

/** A fine pointer that hovers (a mouse or trackpad), not touch. */
const finePointer = () => typeof window !== "undefined" && (window.matchMedia?.("(hover: hover) and (pointer: fine)").matches ?? false);

/**
 * Section reveals: each [data-reveal] inside `root` fades and rises once, when it enters the viewport. Hidden
 * only under `.js` (set before the first render), so without script, or under reduced motion, all is visible.
 */
export function useReveal(root: RefObject<HTMLElement | null>, deps: readonly unknown[]) {
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const pending = [...el.querySelectorAll<HTMLElement>("[data-reveal]:not([data-revealed])")];
    if (pending.length === 0) return;
    if (reducedMotion() || typeof IntersectionObserver === "undefined") {
      for (const p of pending) p.dataset.revealed = "true";
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          (e.target as HTMLElement).dataset.revealed = "true";
          io.unobserve(e.target);
        }
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0 },
    );
    for (const p of pending) io.observe(p);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/** A soft light that follows a fine pointer over `ref` (CSS .glow reads --mx / --my). Off on touch and reduced motion. */
export function useGlow(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el || !finePointer() || reducedMotion()) return;
    let frame = 0;
    let x = 0;
    let y = 0;
    const paint = () => {
      frame = 0;
      el.style.setProperty("--mx", `${x}px`);
      el.style.setProperty("--my", `${y}px`);
    };
    const move = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      x = e.clientX - r.left;
      y = e.clientY - r.top;
      el.dataset.glow = "on";
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const leave = () => {
      el.dataset.glow = "off";
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerleave", leave);
    return () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerleave", leave);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [ref]);
}

/**
 * Calls `start` once, when the page is visible and at least `ratio` of `ref` is in view, after `delay` ms;
 * never under reduced motion, and not once `cancelled()` (the reader used the controls first).
 */
export function useAutoplay(ref: RefObject<HTMLElement | null>, ratio: number, start: () => void, cancelled: () => boolean, delay = 0) {
  useEffect(() => {
    const el = ref.current;
    if (reducedMotion() || !el || typeof IntersectionObserver === "undefined") return;
    let seen = 0;
    let done = false;
    let timer = 0;
    const stop = () => {
      done = true;
      io.disconnect();
      document.removeEventListener("visibilitychange", check);
    };
    const check = () => {
      if (done) return;
      if (cancelled()) return stop();
      if (document.visibilityState === "visible" && seen >= ratio) {
        stop();
        timer = window.setTimeout(() => {
          if (!cancelled()) start();
        }, delay);
      }
    };
    const io = new IntersectionObserver(
      (entries) => {
        seen = entries[entries.length - 1]?.intersectionRatio ?? 0;
        check();
      },
      { threshold: [0, ratio, 1] },
    );
    io.observe(el);
    document.addEventListener("visibilitychange", check);
    return () => {
      stop();
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref]);
}
