"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { modalOpen } from "../../../src/lib/modal";
import { APPROVE_FORM_ID, displayOrder, reviewKeyAction } from "../../../src/lib/review";
import type { RowView } from "./types";

interface ReceiptState {
  open: boolean;
  option: number;
  line: number;
}

interface ReviewCtx {
  rows: RowView[];
  /** The rows the search leaves, grouped as the list shows them (J/K walk these). */
  visible: RowView[];
  query: string;
  setQuery(q: string): void;
  selectedId: string | null;
  /** Declare where a navigation is going (a row click, previous/next, a filter): the list follows at once. */
  select(id: string | null): void;
  /** The quotation option in focus (0-based) — the table's highlighted row and the receipt's default. */
  option: number;
  setOption(i: number): void;
  receipt: ReceiptState;
  openReceipt(option: number, line: number): void;
  closeReceipt(): void;
  hasReceipts: boolean;
}

const Ctx = createContext<ReviewCtx | null>(null);

export function useReview(): ReviewCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("useReview outside ReviewProvider");
  return c;
}

const display = (order: string[], rows: RowView[]) => order.map((id) => rows.find((r) => r.id === id)!).filter(Boolean);

/**
 * The review screen's shared state and keyboard: J/K move through the visible list, A submits the approve form
 * (the very form the button submits — same server action, same fingerprint), R opens or closes the receipt, Esc
 * closes it. / and ⌘K are the shell's (the command palette).
 */
export function ReviewProvider({
  rows,
  order,
  selectedId,
  canApprove,
  hasReceipts,
  children,
}: {
  rows: RowView[];
  /** Row ids in display order (grouped). */
  order: string[];
  selectedId: string | null;
  canApprove: boolean;
  hasReceipts: boolean;
  children: ReactNode;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [option, setOption] = useState(0);
  const [receipt, setReceipt] = useState<ReceiptState>({ open: false, option: 0, line: 0 });
  const opener = useRef<HTMLElement | null>(null);
  // The selection moves at once on J/K (optimistic); the server's render catches up and confirms it.
  const [activeId, setActiveId] = useState(selectedId);
  /** Where the last move went (J/K or a click): a render for a request passed over on the way arrives late and
   *  must not pull the selection back. Expires, so a lost navigation never pins it. */
  const pending = useRef<{ id: string | null; until: number } | null>(null);
  const select = useCallback((id: string | null) => {
    pending.current = { id, until: Date.now() + 5000 };
    setActiveId(id);
  }, []);

  // A new request starts on its first option with the receipt closed.
  useEffect(() => {
    const p = pending.current;
    if (p && Date.now() < p.until && selectedId !== p.id) return;
    pending.current = null;
    setActiveId(selectedId);
    setOption(0);
    setReceipt({ open: false, option: 0, line: 0 });
  }, [selectedId]);

  const visible = useMemo(() => displayOrder(display(order, rows), query), [order, rows, query]);

  const openReceipt = useCallback((o: number, line: number) => {
    if (!hasReceipts) return;
    if (document.activeElement instanceof HTMLElement && !document.activeElement.closest(".rc")) opener.current = document.activeElement;
    setOption(o);
    setReceipt({ open: true, option: o, line });
  }, [hasReceipts]);

  const closeReceipt = useCallback(() => {
    // focus returns to what opened it — before the drawer (which holds focus) unmounts, never via the page body
    const back = opener.current;
    opener.current = null;
    if (back && document.contains(back)) back.focus();
    setReceipt((r) => ({ ...r, open: false }));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      const inEditable = !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
      const action = reviewKeyAction(
        { key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, inEditable, repeat: e.repeat, isComposing: e.isComposing },
        {
          visibleIds: visible.map((r) => r.id),
          activeId,
          selectedId,
          canApprove,
          approveFormPresent: document.getElementById(APPROVE_FORM_ID) !== null,
          hasReceipts,
          receiptOpen: receipt.open,
          // the ⌘K palette or the receipt sheet owns the keyboard: no page key acts (the sheet handles its own Esc)
          modalOpen: modalOpen(),
        },
      );
      if (!action) return;
      e.preventDefault();
      switch (action.type) {
        case "navigate": {
          const row = visible.find((r) => r.id === action.id);
          if (!row) return;
          if (action.focusRow) {
            // the drawer is about to close with the request it described: focus goes to the new row, not the void
            setReceipt((r) => ({ ...r, open: false }));
            opener.current = null;
            document.querySelector<HTMLElement>(`.rl-row[data-id="${CSS.escape(row.id)}"]`)?.focus();
          }
          select(row.id);
          router.push(row.href, { scroll: false });
          return;
        }
        case "submit": {
          const form = document.getElementById(action.formId);
          if (form instanceof HTMLFormElement) form.requestSubmit();
          return;
        }
        case "toggleReceipt":
          if (receipt.open) closeReceipt();
          else openReceipt(option, 0);
          return;
        case "closeReceipt":
          closeReceipt();
          return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visible, selectedId, activeId, router, canApprove, hasReceipts, receipt.open, option, openReceipt, closeReceipt, select]);

  const value: ReviewCtx = { rows, visible, query, setQuery, selectedId: activeId, select, option, setOption, receipt, openReceipt, closeReceipt, hasReceipts };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
