"use client";

import { useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

/**
 * The interaction layer of a column chart (server-rendered points as children, each `[data-point]`):
 *  - one tab stop: the group is entered once, then ← / → move a day, Home / End jump to the first / last (a roving
 *    tabindex), and the focused point shows the same tooltip as hover;
 *  - the pointer finds the nearest day by its x position (a thin 90-day column needs no aiming), marking it active.
 * Nothing is computed here: every value is already in each point's label and tooltip, and in the table twin.
 */
export function PointNav({ label, className, children }: { label: string; className: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const points = () => Array.from(ref.current?.querySelectorAll<HTMLElement>("[data-point]") ?? []);
  const activate = (el: HTMLElement | null) => {
    for (const p of points()) if (p !== el) p.removeAttribute("data-active");
    el?.setAttribute("data-active", "");
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const all = points();
    const at = all.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    const to = e.key === "ArrowRight" ? at + 1 : e.key === "ArrowLeft" ? at - 1 : e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    const next = all[Math.max(0, Math.min(all.length - 1, to))]!;
    for (const p of all) p.tabIndex = p === next ? 0 : -1;
    next.focus();
    activate(next);
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "touch") return;
    const all = points();
    const box = ref.current?.getBoundingClientRect();
    if (!box || all.length === 0 || box.width <= 0) return;
    const i = Math.floor(((e.clientX - box.left) / box.width) * all.length);
    activate(all[Math.max(0, Math.min(all.length - 1, i))] ?? null);
  };

  return (
    <div
      ref={ref}
      className={className}
      role="list"
      aria-label={label}
      onKeyDown={onKeyDown}
      onPointerMove={onPointerMove}
      onPointerLeave={() => activate(null)}
      onFocus={(e) => activate((e.target as HTMLElement).closest<HTMLElement>("[data-point]"))}
      onBlur={(e) => {
        if (!ref.current?.contains(e.relatedTarget as Node | null)) activate(null);
      }}
    >
      {children}
    </div>
  );
}
