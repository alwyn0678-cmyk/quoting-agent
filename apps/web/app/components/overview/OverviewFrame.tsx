"use client";

import { useTransition, type MouseEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { PERIODS, periodHref, type Period } from "../../../src/lib/overview";
import { Icon } from "../Icon";

/**
 * The filter row above everything it scopes, and the body it scopes. The period is a set of real links (the URL is
 * the state: /?period=7d, …), so it works without scripts and with Tab + Enter; with scripts a click navigates in a
 * transition and the previous figures stay on screen, dimmed, until the next period's arrive — no skeleton flash,
 * no layout jump.
 */
export function OverviewFrame({ period, children }: { period: Period; children: ReactNode }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const go = (e: MouseEvent<HTMLAnchorElement>, href: string) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    startTransition(() => router.push(href, { scroll: false }));
  };
  return (
    <div className="ov">
      <div className="ov-bar">
        <nav className="seg" aria-label="Period">
          {PERIODS.map((p) => (
            <a key={p} href={periodHref(p)} className={`seg-o${p === period ? " on" : ""}`} aria-current={p === period ? "page" : undefined} onClick={(e) => go(e, periodHref(p))}>
              Last {p} days
            </a>
          ))}
        </nav>
        <span className="ov-meta">
          <Icon name="clock" size={13} />
          Changes compare with the previous {period} days · UTC days
        </span>
      </div>
      <div className="ov-body" data-busy={pending ? "" : undefined} aria-busy={pending || undefined}>
        {children}
      </div>
    </div>
  );
}
