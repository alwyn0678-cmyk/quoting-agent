import { useEffect, type RefObject } from "react";

/** Motion: one soft reveal a section, once. No animation library and nothing that loops or moves a number:
 *  the browser animates CSS; this only sets an attribute. */

export const reducedMotion = () => typeof window !== "undefined" && (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);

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
