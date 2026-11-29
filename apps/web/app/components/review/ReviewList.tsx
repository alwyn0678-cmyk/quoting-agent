"use client";

import Link from "next/link";
import { useEffect, useRef, type ReactNode } from "react";
import { groupRows, isPlainClick } from "../../../src/lib/review";
import { Icon } from "../Icon";
import { SEARCH_EVENT } from "../ShellControls";
import { StatusBadge } from "../StatusBadge";
import { useReview } from "./ReviewProvider";
import type { FilterLink, RowView } from "./types";

function Row({ r, selected, onPick }: { r: RowView; selected: boolean; onPick: (id: string) => void }) {
  return (
    <li>
      <Link href={r.href} scroll={false} onClick={(e) => isPlainClick(e) && onPick(r.id)} className={`rl-row${selected ? " sel" : ""}`} aria-current={selected ? "true" : undefined} data-id={r.id}>
        <span className="rl-a">
          <span className="rl-who">{r.sender}</span>
          {r.amount ? <span className="rl-amt num">{r.amount}</span> : <span className="rl-amt none">No quote</span>}
        </span>
        <span className="rl-b">{r.subject}</span>
        <span className="rl-c">
          {r.lane ? <span className={`rl-lane${r.laneCoded ? " code" : " plain"}`}>{r.lane}</span> : null}
          {r.meta ? <span className="rl-meta">{r.lane ? "· " : ""}{r.meta}</span> : null}
          <span className="rl-tags">
            {r.reason ? <span className="tg wrn">{r.reason}</span> : null}
            {r.flag ? (
              <span className="tg dng">
                <Icon name="shield" size={12} />
                Injection
              </span>
            ) : null}
            {r.archived ? <span className="tg pl">Archived</span> : null}
            {r.status !== "awaiting_review" && r.status !== "escalated" ? <StatusBadge status={r.status} /> : null}
          </span>
        </span>
      </Link>
    </li>
  );
}

/**
 * The request list: title and count, the search box (the shell's / and ⌘K land here; Stage 1 searches the loaded
 * list only), the filters with exact counts, and the rows grouped by what they need. Rows are links, so the list
 * works without scripts; J/K (ReviewProvider) walk the same order.
 */
export function ReviewList({
  title,
  summary,
  filters,
  older,
  newer,
  emptyText,
}: {
  title: string;
  summary: string;
  filters: FilterLink[];
  older: string | null;
  newer: string | null;
  emptyText: string;
}) {
  const { rows, visible, query, setQuery, selectedId, select } = useReview();
  const input = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onSearch = (e: Event) => {
      e.preventDefault();
      input.current?.focus();
      input.current?.select();
    };
    window.addEventListener(SEARCH_EVENT, onSearch);
    if (window.location.hash === "#search") {
      input.current?.focus();
      history.replaceState(null, "", window.location.pathname + window.location.search);
    }
    return () => window.removeEventListener(SEARCH_EVENT, onSearch);
  }, []);

  // Keep the selected row in view as J/K move.
  useEffect(() => {
    if (!selectedId) return;
    const el = scroller.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(selectedId)}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  const groups = groupRows(visible);
  return (
    <section className="rl" aria-label={`${title} list`}>
      <header className="rl-head">
        <div className="rl-top">
          <h1 className="rl-title">{title}</h1>
          <span className="rl-sub">{summary}</span>
        </div>
        <label className="rl-search">
          <Icon name="search" size={14} />
          <span className="sr-only">Search this list</span>
          <input
            ref={input}
            type="search"
            placeholder="Search requests"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                if (query) setQuery("");
                else e.currentTarget.blur();
                e.preventDefault();
              }
            }}
            aria-keyshortcuts="/ Meta+K Control+K"
            autoComplete="off"
            spellCheck={false}
          />
          <kbd aria-hidden>/</kbd>
        </label>
        <nav className="rl-filters" aria-label="Filter requests">
          {filters.map((f) => (
            <Link key={f.key} href={f.href} onClick={(e) => isPlainClick(e) && select(null)} className={`rl-f${f.on ? " on" : ""}`} aria-current={f.on ? "page" : undefined} scroll={false}>
              {f.label}
              <span className="num">{f.count}</span>
            </Link>
          ))}
        </nav>
      </header>
      <div className="rl-scroll" ref={scroller}>
        {rows.length === 0 ? <p className="rl-empty">{emptyText}</p> : null}
        {rows.length > 0 && visible.length === 0 ? (
          <p className="rl-empty" role="status">
            No request in this list matches “{query}”. Search covers the {rows.length} loaded here.
          </p>
        ) : null}
        {groups.map((g) => (
          <section key={g.key} className="rl-group" aria-labelledby={`g-${g.key}`}>
            <h2 className="rl-gh" id={`g-${g.key}`}>
              {g.label} <span className="num">{g.rows.length}</span>
              <span className="rl-ln" aria-hidden />
            </h2>
            <ul className="rl-rows">
              {g.rows.map((r) => (
                <Row key={r.id} r={r} selected={r.id === selectedId} onPick={select} />
              ))}
            </ul>
          </section>
        ))}
        {older || newer ? (
          <nav className="pager" aria-label="Pages">
            {newer ? <Link href={newer}>← Newer</Link> : <span />}
            {older ? <Link href={older}>Older →</Link> : <span />}
          </nav>
        ) : null}
      </div>
      <footer className="rl-foot" aria-label="Keyboard shortcuts">
        <span>
          <kbd>J</kbd>
          <kbd>K</kbd> move
        </span>
        <span>
          <kbd>/</kbd> search
        </span>
        <span>
          <kbd>R</kbd> receipt
        </span>
        <span>
          <kbd>A</kbd> approve
        </span>
      </footer>
    </section>
  );
}

/** Crumb, position, previous/next and the request's actions (server-rendered forms passed in). */
export function DetailBar({ tabLabel, listHref, children }: { tabLabel: string; listHref: string; children?: ReactNode }) {
  const { visible, selectedId, select } = useReview();
  const at = visible.findIndex((r) => r.id === selectedId);
  const prev = at > 0 ? visible[at - 1] : undefined;
  const next = at >= 0 && at < visible.length - 1 ? visible[at + 1] : undefined;
  return (
    <div className="rv-bar">
      <Link href={listHref} className="rv-back" scroll={false} onClick={(e) => isPlainClick(e) && select(null)}>
        <Icon name="left" size={16} />
        {tabLabel}
      </Link>
      <nav className="crumb" aria-label="Position">
        <span className="crumb-tab">{tabLabel}</span>
        <Icon name="right" size={12} className="crumb-sep" />
        <b className="num">{at >= 0 ? `${at + 1} of ${visible.length}` : "Not in this list"}</b>
      </nav>
      <span className="rv-step">
        {prev ? (
          <Link href={prev.href} scroll={false} onClick={(e) => isPlainClick(e) && select(prev.id)} className="icon-btn" aria-label="Previous request (K)" title="Previous (K)">
            <Icon name="up" size={16} />
          </Link>
        ) : (
          <span className="icon-btn off" aria-hidden>
            <Icon name="up" size={16} />
          </span>
        )}
        {next ? (
          <Link href={next.href} scroll={false} onClick={(e) => isPlainClick(e) && select(next.id)} className="icon-btn" aria-label="Next request (J)" title="Next (J)">
            <Icon name="down" size={16} />
          </Link>
        ) : (
          <span className="icon-btn off" aria-hidden>
            <Icon name="down" size={16} />
          </span>
        )}
      </span>
      <div className="rv-actions">{children}</div>
    </div>
  );
}
