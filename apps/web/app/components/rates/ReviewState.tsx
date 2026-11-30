"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { activationState, type ActivationFacts, type ActivationState } from "../../../src/lib/rates";
import { modalOpen } from "../../../src/lib/modal";
import { activateOnKey, focusPlace } from "../../../src/lib/rate-keys";

/**
 * The rate-import review's browser state: which warning codes the reviewer acknowledged, which issue the inspector shows,
 * and the end date for an open-ended validity. The activation rule (src/lib/rates.ts activationState) is computed from it
 * here — the same rule the server action re-runs on a fresh read, and activate_rate_import enforces again. Keys: J/K or
 * ↑/↓ move between issues, Space (on a warning's checkbox) acknowledges, Enter opens its cell, ⌘↵ / Ctrl+↵ activates —
 * only from the review itself, never from another form (the rejection reason), never on a held key, never twice
 * (src/lib/rate-keys.ts, tested). `pending` is reported from inside the activate form while it submits.
 */

export const ACTIVATE_FORM_ID = "activate-form";

interface ReviewStateValue {
  facts: ActivationFacts;
  canAct: boolean;
  acked: string[];
  toggle(code: string, on?: boolean): void;
  sel: string | null;
  select(code: string): void;
  validTo: string;
  setValidTo(v: string): void;
  state: ActivationState;
  /** An activation is being submitted: Activate is disabled everywhere and ⌘↵ does nothing. */
  pending: boolean;
  setPending(p: boolean): void;
  /** Issue codes in display order (warnings, then blocking): what J/K move through. */
  order: string[];
}

const Ctx = createContext<ReviewStateValue | null>(null);

export function useReviewState(): ReviewStateValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useReviewState outside ReviewStateProvider");
  return v;
}

export function ReviewStateProvider({ facts, canAct, order, children }: { facts: ActivationFacts; canAct: boolean; order: string[]; children: ReactNode }) {
  const [acked, setAcked] = useState<string[]>([]);
  const [sel, setSel] = useState<string | null>(order[0] ?? null);
  const [validTo, setValidTo] = useState("");
  const [pending, setPending] = useState(false);
  const toggle = useCallback((code: string, on?: boolean) => {
    setAcked((prev) => {
      const has = prev.includes(code);
      const want = on ?? !has;
      return want === has ? prev : want ? [...prev, code] : prev.filter((c) => c !== code);
    });
  }, []);
  const state = useMemo(() => activationState(facts, acked, validTo || null), [facts, acked, validTo]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.isContentEditable || /^(TEXTAREA|SELECT)$/.test(t.tagName) || (t.tagName === "INPUT" && !/^(checkbox|radio)$/.test((t as HTMLInputElement).type)));
      // the ⌘K palette (any modal) owns the keyboard: neither ⌘↵ nor J/K acts behind it
      const modal = modalOpen();
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        const go = activateOnKey(
          { key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, repeat: e.repeat },
          { canAct, allowed: state.allowed, pending, focus: focusPlace(t, ACTIVATE_FORM_ID), modalOpen: modal },
        );
        if (!go) return;
        e.preventDefault();
        (document.getElementById(ACTIVATE_FORM_ID) as HTMLFormElement | null)?.requestSubmit();
        return;
      }
      if (modal || typing || e.metaKey || e.ctrlKey || e.altKey || order.length === 0) return;
      const delta = e.key === "j" || e.key === "ArrowDown" ? 1 : e.key === "k" || e.key === "ArrowUp" ? -1 : 0;
      if (delta === 0) return;
      // arrows scroll the page unless a review row has focus
      if (e.key.startsWith("Arrow") && !(t && t.closest("[data-issue]"))) return;
      e.preventDefault();
      const i = sel ? order.indexOf(sel) : -1;
      const next = order[Math.min(order.length - 1, Math.max(0, i + delta))]!;
      setSel(next);
      (document.querySelector(`[data-issue="${CSS.escape(next)}"] input, [data-issue="${CSS.escape(next)}"]`) as HTMLElement | null)?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canAct, state.allowed, pending, order, sel]);

  const value = useMemo<ReviewStateValue>(
    () => ({ facts, canAct, acked, toggle, sel, select: setSel, validTo, setValidTo, state, pending, setPending, order }),
    [facts, canAct, acked, toggle, sel, validTo, state, pending, order],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
