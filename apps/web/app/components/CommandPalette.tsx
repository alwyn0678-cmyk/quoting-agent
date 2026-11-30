"use client";

import { Fragment, useCallback, useEffect, useId, useMemo, useReducer, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "../../lib/supabase/client";
import { sinceLabel } from "../../src/lib/customers";
import { minorMoney } from "../../src/lib/format";
import { inertOutside, modalOpen } from "../../src/lib/modal";
import {
  freshResults, matchCommands, openKey, PALETTE_COMMANDS, paletteGroups, paletteKeyAction, SEARCH_START, searchReducer, staleResults, type PaletteItem,
} from "../../src/lib/palette";
import { debounce, highlight, isSearchable, resultHref, runSearch, SEARCH_MAX, snippetWindow, type SearchResult } from "../../src/lib/search";
import { mayLeave } from "../../src/lib/unsaved";
import { Icon } from "./Icon";
import { StatusBadge } from "./StatusBadge";


const FIELD_LABEL = { sender: "Sender", subject: "Subject", lane: "Lane", company: "Company" } as const;
const MODE_SHORT: Record<string, string> = { FCL: "FCL", LCL: "LCL", AIR: "Air", LTL: "LTL", FTL: "FTL", RAIL: "Rail", BARGE: "Barge", EXPRESS: "Express", DRAYAGE: "Drayage", MULTIMODAL: "Multimodal" };

/** The query's words marked in a text — as text nodes and <mark>s, never HTML. */
function Marked({ text, query }: { text: string; query: string }) {
  return (
    <>
      {highlight(text, query).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <Fragment key={i}>{p.text}</Fragment>))}
    </>
  );
}

function itemHref(item: PaletteItem): string {
  return item.kind === "command" ? item.command.href : resultHref(item.result);
}
function ResultRow({ r, query }: { r: SearchResult; query: string }) {
  const now = new Date();
  if (r.type === "customer") {
    return (
      <>
        <span className="pal-ic" aria-hidden>
          <Icon name="users" size={16} />
        </span>
        <span className="pal-tx">
          <span className="pal-t">
            <Marked text={r.title ?? r.subtitle} query={query} />
          </span>
          <span className="pal-s">
            {r.title !== null && r.title !== r.subtitle ? (
              <>
                <Marked text={r.subtitle} query={query} />
                {" · "}
              </>
            ) : null}
            {r.count} request{r.count === 1 ? "" : "s"} · last {sinceLabel(r.at, now)}
          </span>
        </span>
      </>
    );
  }
  const second = r.field === "subject" || r.snippet === null
    ? [r.subtitle, r.lane].filter(Boolean).join(" · ")
    : `${FIELD_LABEL[r.field]}: ${snippetWindow(r.snippet, query, 96)}`;
  const total = r.type === "quote" && r.total_minor !== null && r.currency !== null ? minorMoney(r.total_minor, r.currency) : null;
  return (
    <>
      <span className="pal-ic" aria-hidden>
        <Icon name={r.type === "quote" ? "doc" : "inbox"} size={16} />
      </span>
      <span className="pal-tx">
        <span className="pal-t">{r.title === null ? <span className="muted">(no subject)</span> : <Marked text={r.title} query={query} />}</span>
        <span className="pal-s">
          <Marked text={second} query={query} />
        </span>
      </span>
      <span className="pal-m">
        {total ? <b className="num">{total}</b> : r.mode ? <span className="pal-mode">{MODE_SHORT[r.mode] ?? r.mode}</span> : null}
        <span className="pal-mr">
          {r.archived ? <span className="tg pl">Archived</span> : <StatusBadge status={r.status} />}
          <span className="pal-at">{sinceLabel(r.at, now)}</span>
        </span>
      </span>
    </>
  );
}

/**
 * The command palette: the sidebar's search button, ⌘K or / open it on every page (palette.ts openKey — never a key from
 * another text field). It searches the company's customers, requests and quotes through dashboard_search (0044: tenant-
 * scoped, role-checked; the browser asks only once typing pauses and shows only the latest answer) and offers Go to for every
 * page. ↑ ↓ move, Enter opens, Esc closes; focus stays in the dialog and returns to where it was. Unsaved Settings edits are
 * never left without a confirmation (unsaved.ts).
 */
export function CommandPalette() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [state, dispatch] = useReducer(searchReducer, SEARCH_START);
  const query = state.query;
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const tickets = useRef(0);
  const uid = useId().replace(/:/g, "");
  const ids = { title: `${uid}-t`, list: `${uid}-l`, status: `${uid}-s`, opt: (i: number) => `${uid}-o${i}` };

  // the ticket is taken per keystroke (onChange), before the pause: an answer to an earlier keystroke is never shown
  const search = useMemo(
    () =>
      debounce((q: string, ticket: number) => {
        runSearch(createSupabaseBrowserClient(), q).then(
          (results) => dispatch({ type: "answered", ticket, results }),
          (e: unknown) => {
            console.error("dashboard_search failed", e);
            dispatch({ type: "failed", ticket });
          },
        );
      }, 160),
    [],
  );

  const results = freshResults(state);
  const stale = staleResults(state);
  const groups = useMemo(() => paletteGroups(query, matchCommands(PALETTE_COMMANDS, query), results), [query, results]);
  const items = useMemo(() => groups.flatMap((g) => g.items), [groups]);

  const show = useCallback(() => {
    if (modalOpen()) return; // another dialog owns the page (the receipt sheet): it closes first
    const a = document.activeElement;
    opener.current = a instanceof HTMLElement && a !== document.body ? a : null;
    setOpen(true);
  }, []);
  const close = useCallback((restore = true) => {
    search.cancel();
    tickets.current += 1;
    dispatch({ type: "typed", query: "", ticket: tickets.current, searchable: false });
    setOpen(false);
    setActive(0);
    const back = opener.current;
    opener.current = null;
    // the shell is no longer inert once the dialog is gone; focus goes back to where it was
    if (restore && back) requestAnimationFrame(() => document.contains(back) && back.focus());
  }, [search]);

  const choose = useCallback(
    (item: PaletteItem | undefined) => {
      if (!item) return;
      if (!mayLeave((m) => window.confirm(m))) return;
      close(false);
      router.push(itemHref(item));
    },
    [close, router],
  );

  // ⌘K and / from anywhere on the page (never a key another text field owns; never while another dialog is open)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (!open && modalOpen()) return;
      const t = e.target as HTMLElement | null;
      const inEditable = !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
      const inPalette = !!t && t === input.current;
      const k = openKey({ key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, inEditable, inPalette, isComposing: e.isComposing }, open);
      if (k === "open") {
        e.preventDefault();
        show();
      } else if (k === "close") {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, show, close]);

  // While open: the dialog owns the keyboard. A key aimed anywhere but its input or close button (focus lost to the page,
  // say after a click on a quiet part of the dialog) is stopped before any page handler sees it, and focus returns to the
  // input; the rest of the page is inert (modal.ts).
  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    const undo = dialog.current ? inertOutside(dialog.current, document.body) : () => {};
    const onCapture = (e: KeyboardEvent) => {
      if (dialog.current?.contains(e.target as Node)) return;
      e.stopPropagation();
      e.preventDefault();
      if (e.key === "Escape") close();
      else input.current?.focus();
    };
    window.addEventListener("keydown", onCapture, true);
    return () => {
      window.removeEventListener("keydown", onCapture, true);
      undo();
    };
  }, [open, close]);

  // keep the active option in view
  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLElement>(`[id="${CSS.escape(`${uid}-o${active}`)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open, uid, items]);

  const onChange = (q: string) => {
    tickets.current += 1;
    const ticket = tickets.current;
    const searchable = isSearchable(q);
    dispatch({ type: "typed", query: q, ticket, searchable });
    setActive(0);
    if (searchable) search.call(q, ticket);
    else search.cancel();
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    const a = paletteKeyAction({ key: e.key, isComposing: e.nativeEvent.isComposing }, { count: items.length, active });
    if (!a) {
      if (e.key === "Tab") {
        // the dialog holds focus: the input and its close button
        e.preventDefault();
        (e.currentTarget.parentElement?.querySelector<HTMLElement>(".pal-x") ?? e.currentTarget).focus();
      }
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (a.type === "move") setActive(a.to);
    else if (a.type === "choose") choose(items[a.index]);
    else close();
  };

  const status =
    state.status === "error"
      ? "Search is not available right now — the pages are still one keystroke away."
      : query.trim() === ""
        ? "Type to search customers, requests and quotes — or pick a page."
        : !isSearchable(query)
          ? "Type at least three letters or digits to search."
          : state.status === "busy"
            ? "Searching…"
            : results.length === 0
              ? `No customer, request or quote matches every word of “${query.trim()}”.`
              : `${results.length} result${results.length === 1 ? "" : "s"}`;

  let n = -1;
  return (
    <>
      <button type="button" className="side-search" onClick={show} aria-keyshortcuts="/ Meta+K Control+K" aria-haspopup="dialog" title="Search or jump to (/ or ⌘K)">
        <Icon name="search" size={15} />
        <span className="side-search-t">Search or jump to</span>
        <kbd>⌘K</kbd>
      </button>
      {open ? createPortal(
        <div className="pal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
          <div
            className="pal"
            role="dialog"
            aria-modal="true"
            aria-labelledby={ids.title}
            ref={dialog}
            // a click on a quiet part of the dialog keeps focus in the input (the options still take their click)
            onMouseDown={(e) => {
              if (e.target !== input.current && !(e.target as Element).closest(".pal-x")) e.preventDefault();
            }}
          >
            <h2 id={ids.title} className="sr-only">
              Search and go to
            </h2>
            <div className="pal-in">
              <Icon name="search" size={17} />
              <input
                ref={input}
                type="text"
                role="combobox"
                aria-expanded="true"
                aria-controls={ids.list}
                aria-autocomplete="list"
                aria-activedescendant={items.length > 0 ? ids.opt(active) : undefined}
                aria-describedby={ids.status}
                placeholder="Search customers, requests and quotes"
                value={query}
                maxLength={SEARCH_MAX}
                onChange={(e) => onChange(e.target.value)}
                onKeyDown={onKeyDown}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                enterKeyHint="go"
              />
              {state.status === "busy" ? <span className="pal-spin" aria-hidden /> : null}
              <button
                type="button"
                className="pal-x icon-btn"
                aria-label="Close search"
                onClick={() => close()}
                onKeyDown={(e) => {
                  if (e.key === "Tab") {
                    e.preventDefault();
                    input.current?.focus();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    close();
                  }
                }}
              >
                <kbd className="pal-esc">Esc</kbd>
                <Icon name="x" size={16} />
              </button>
            </div>
            <p className="pal-status" id={ids.status} role="status">
              {status}
            </p>
            <div className="pal-list" id={ids.list} role="listbox" aria-label="Results" ref={list}>
              {groups.map((g) => (
                <div role="group" aria-labelledby={`${ids.list}-${g.label}`} key={g.label} className="pal-g">
                  <div className="pal-gh" id={`${ids.list}-${g.label}`} role="presentation">
                    {g.label}
                  </div>
                  {g.items.map((item) => {
                    n += 1;
                    const i = n;
                    return (
                      <div
                        key={item.kind === "command" ? item.command.id : `${item.result.type}:${item.result.id}`}
                        id={ids.opt(i)}
                        role="option"
                        aria-selected={i === active}
                        className={`pal-o${i === active ? " on" : ""}${item.kind === "command" ? " cmd" : ""}`}
                        onMouseMove={() => i !== active && setActive(i)}
                        onClick={() => choose(item)}
                      >
                        {item.kind === "command" ? (
                          <>
                            <span className="pal-ic" aria-hidden>
                              <Icon name={item.command.icon} size={16} />
                            </span>
                            <span className="pal-tx">
                              <span className="pal-t">
                                <Marked text={item.command.label} query={query} />
                              </span>
                            </span>
                          </>
                        ) : (
                          <ResultRow r={item.result} query={query} />
                        )}
                        <span className="pal-go" aria-hidden>
                          <Icon name="enter" size={14} />
                        </span>
                      </div>
                    );
                  })}
                </div>
              ))}
              {stale.length > 0 ? (
                // the answer to an earlier keystroke, dimmed while the new one is on its way: shown, never offered or opened
                <div className="pal-stale" aria-hidden>
                  {stale.map((r) => (
                    <div key={`${r.type}:${r.id}`} className="pal-o">
                      <ResultRow r={r} query={query} />
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
            <div className="pal-foot" aria-hidden>
              <span>
                <kbd>↑</kbd>
                <kbd>↓</kbd> move
              </span>
              <span>
                <kbd>Enter</kbd> open
              </span>
              <span>
                <kbd>Esc</kbd> close
              </span>
              <span className="pal-scope">Your company&apos;s records only</span>
            </div>
          </div>
        </div>,
        document.body,
      ) : null}
    </>
  );
}
