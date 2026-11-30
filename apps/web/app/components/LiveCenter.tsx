"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "../../lib/supabase/client";
import type { AlertItem } from "../../src/lib/alerts";
import { LIVE, refreshDelay } from "../../src/lib/live";
import { inertOutside, modalOpen } from "../../src/lib/modal";
import {
  BATCH_MS, announce, batchSummary, desktopText, eventFromAuditInsert, eventFromRequestInsert, mergeFeed, shouldNotifyDesktop, unreadCount,
  type AnnounceState, type FeedEntry, type LiveEvent,
} from "../../src/lib/notify";
import { Icon } from "./Icon";

const SEEN_AT = "qa.live.seenAt";
const SEEN_ALERTS = "qa.live.seenAlerts";
const DESKTOP = "qa.live.desktop";
const store = {
  get(k: string): string | null {
    try {
      return window.localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k: string, v: string) {
    try {
      window.localStorage.setItem(k, v);
    } catch {
      /* private mode: per-tab only */
    }
  },
};
type Permission = "granted" | "denied" | "default" | "unsupported";
const permissionNow = (): Permission => (typeof Notification === "undefined" ? "unsupported" : Notification.permission);
const KIND_TEXT: Record<FeedEntry["kind"], string> = { new: "New request", ready: "Ready for review", escalated: "Escalated", approved: "Approved by a teammate" };

/**
 * The shell's live centre (dashboard Stage 5). One Supabase Realtime channel per tab, under the member's own token, so
 * Realtime checks each change against their RLS: only their company's rows arrive, and a removed member's none. It listens
 * to INSERTs and UPDATEs only (Realtime does not RLS-check DELETEs): a request or draft change soft-refreshes the page
 * (the existing rule: "instant" on review pages, "calm" on the Overview — src/lib/live.ts), and new requests, quotes ready
 * for review, escalations and a teammate's approval become notifications (src/lib/notify.ts). A burst is one summary — one
 * toast, one sentence in the one polite live region (at most every 10 s), one browser notification if the member opted in
 * and the tab is hidden. If Realtime is unavailable the page keeps the polling refresh it always had and the bell says so.
 * The bell's panel is a modal (aria-modal): page keys stand down (modalOpen), the rest of the page is inert, Esc closes it.
 * Server alerts (dashboard_alerts) are passed in and shown in the panel; they count as unread until the panel is opened.
 */
export function LiveCenter({ mode = "instant", alerts }: { mode?: keyof typeof LIVE; alerts: AlertItem[] | null }) {
  const router = useRouter();
  const [status, setStatus] = useState<"connecting" | "live" | "polling">("connecting");
  const [feed, setFeed] = useState<FeedEntry[]>([]);
  const [toast, setToast] = useState<{ text: string; key: number } | null>(null);
  const [spoken, setSpoken] = useState("");
  const [open, setOpen] = useState(false);
  const [seenAt, setSeenAt] = useState<string | null>(null);
  const [seenAlerts, setSeenAlerts] = useState<ReadonlySet<string>>(new Set());
  const [desktop, setDesktop] = useState(false);
  const [permission, setPermission] = useState<Permission>("unsupported");
  const panel = useRef<HTMLDivElement>(null);
  const bell = useRef<HTMLButtonElement>(null);
  const uid = useId().replace(/:/g, "");

  const [mounted, setMounted] = useState(false);
  // per-browser memory: when the bell was last opened, which alerts were seen, the desktop opt-in
  useEffect(() => {
    setMounted(true);
    setSeenAt(store.get(SEEN_AT));
    try {
      setSeenAlerts(new Set(JSON.parse(store.get(SEEN_ALERTS) ?? "[]") as string[]));
    } catch {
      setSeenAlerts(new Set());
    }
    setDesktop(store.get(DESKTOP) === "on");
    setPermission(permissionNow());
  }, []);

  // the latest values the channel's callbacks read (the channel is opened once per mount)
  const live = useRef({ desktop, permission });
  live.current = { desktop, permission };

  useEffect(() => {
    const m = LIVE[mode];
    const supabase = createSupabaseBrowserClient();
    let last = Date.now();
    let pending: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      const wait = refreshDelay({ now: Date.now(), last, visible: document.visibilityState === "visible", mode: m });
      if (wait === null || pending !== undefined) return;
      pending = setTimeout(() => {
        pending = undefined;
        last = Date.now();
        router.refresh();
      }, wait);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - last >= m.safetyMs) refresh();
    };

    // notifications: events wait BATCH_MS, then become one summary
    const subjects = new Map<string, string | null>();
    let batch: LiveEvent[] = [];
    let flush: ReturnType<typeof setTimeout> | undefined;
    let speech: AnnounceState = { lastAt: -Infinity, pending: [] };
    let speechTimer: ReturnType<typeof setTimeout> | undefined;
    const say = (events: LiveEvent[]) => {
      const r = announce(speech, events, Date.now());
      speech = r.state;
      if (r.say) setSpoken(r.say);
      if (speech.pending.length > 0 && speechTimer === undefined) {
        speechTimer = setTimeout(() => {
          speechTimer = undefined;
          say([]);
        }, Math.max(0, speech.lastAt + 10_000 - Date.now()) + 50);
      }
    };
    const push = (e: LiveEvent | null) => {
      if (!e) return;
      batch.push(e);
      if (flush === undefined) {
        flush = setTimeout(() => {
          flush = undefined;
          const events = batch.map((x) => ({ ...x, subject: x.subject ?? subjects.get(x.requestId) ?? null }));
          batch = [];
          setFeed((f) => mergeFeed(f, events, new Date().toISOString()));
          const text = batchSummary(events);
          if (text) setToast({ text, key: Date.now() });
          say(events);
          const { desktop: optedIn, permission: p } = live.current;
          if (shouldNotifyDesktop({ optedIn, permission: p, hidden: document.visibilityState === "hidden" })) {
            try {
              new Notification("QuoteAgent", { body: desktopText(events), tag: "quoteagent-live" });
            } catch {
              /* a browser that refuses page notifications: the bell still has it */
            }
          }
        }, BATCH_MS);
      }
    };
    const remember = (payload: unknown) => {
      const r = (payload as { new?: { id?: unknown; subject?: unknown } } | null)?.new;
      if (r && typeof r.id === "string") subjects.set(r.id, typeof r.subject === "string" ? r.subject.slice(0, 160) : null);
    };

    let channel: ReturnType<typeof supabase.channel> | undefined;
    let cancelled = false;
    void (async () => {
      // Hand the member's JWT to Realtime so postgres_changes are RLS-filtered to their company.
      const { data } = await supabase.auth.getSession();
      if (cancelled) return;
      const token = data.session?.access_token;
      const me = data.session?.user.id ?? null;
      if (token) supabase.realtime.setAuth(token);
      // a unique topic: the browser client is a singleton and channel(topic) returns an existing channel for a topic
      channel = supabase
        .channel(`dashboard-live-${crypto.randomUUID()}`)
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "quote_requests" }, (p) => {
          remember(p);
          push(eventFromRequestInsert(p));
          refresh();
        })
        .on("postgres_changes", { event: "UPDATE", schema: "public", table: "quote_requests" }, (p) => {
          remember(p);
          refresh();
        })
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "drafts" }, refresh)
        .on("postgres_changes", { event: "UPDATE", schema: "public", table: "drafts" }, refresh)
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "audit_log", filter: "event=eq.transition" }, (p) => push(eventFromAuditInsert(p, me)))
        .subscribe((s) => {
          if (cancelled) return;
          setStatus(s === "SUBSCRIBED" ? "live" : s === "CHANNEL_ERROR" || s === "TIMED_OUT" || s === "CLOSED" ? "polling" : "connecting");
        });
    })();

    // the safety net and the fallback: the polling refresh runs whatever Realtime does
    const id = setInterval(refresh, m.safetyMs);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      clearInterval(id);
      for (const t of [pending, flush, speechTimer]) if (t !== undefined) clearTimeout(t);
      document.removeEventListener("visibilitychange", onVisible);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [router, mode]);

  // a toast stays 6 s (longer while hovered or focused is not needed: everything in it is in the bell)
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 6_000);
    return () => clearTimeout(t);
  }, [toast]);

  const alertList = alerts ?? [];
  const unread = unreadCount(feed, seenAt, alertList.map((a) => a.key), seenAlerts);

  const close = useCallback(() => {
    setOpen(false);
    requestAnimationFrame(() => bell.current?.focus());
  }, []);
  const show = () => {
    if (modalOpen()) return;
    setOpen(true);
    const now = new Date().toISOString();
    store.set(SEEN_AT, now);
    setSeenAt(now);
    const keys = new Set([...seenAlerts, ...alertList.map((a) => a.key)]);
    const kept = [...keys].slice(-200);
    store.set(SEEN_ALERTS, JSON.stringify(kept));
    setSeenAlerts(new Set(kept));
  };

  // the panel owns the keyboard while open: Esc closes; Tab stays inside; the rest of the page is inert
  useEffect(() => {
    if (!open) return;
    const el = panel.current;
    if (!el) return;
    el.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    const undo = inertOutside(el, document.body);
    const onKey = (e: KeyboardEvent) => {
      if (modalOpen(document, el)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      } else if (e.key === "Tab") {
        const f = [...el.querySelectorAll<HTMLElement>("a[href], button:not([disabled])")];
        if (f.length === 0) return;
        const first = f[0]!, lastEl = f[f.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          lastEl.focus();
        } else if (!e.shiftKey && document.activeElement === lastEl) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      undo();
    };
  }, [open, close]);

  const toggleDesktop = async () => {
    if (desktop) {
      store.set(DESKTOP, "off");
      setDesktop(false);
      return;
    }
    if (typeof Notification === "undefined") {
      setPermission("unsupported");
      return;
    }
    const p = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
    setPermission(p);
    if (p === "granted") {
      store.set(DESKTOP, "on");
      setDesktop(true);
    }
  };

  const statusText = status === "live" ? "Live — updates arrive as they happen" : status === "polling" ? `Live updates paused — refreshing every ${LIVE[mode].safetyMs / 1000} s` : "Connecting to live updates…";
  const label = unread > 0 ? `Notifications, ${unread} unread` : "Notifications";

  return (
    <>
      <button type="button" ref={bell} className="icon-btn bell" aria-haspopup="dialog" aria-expanded={open} aria-label={label} title={label} onClick={show}>
        <Icon name="bell" size={17} />
        {unread > 0 ? (
          <span className="bell-n num" aria-hidden>
            {unread > 99 ? "99+" : unread}
          </span>
        ) : null}
        <span className={`bell-dot ${status}`} aria-hidden />
      </button>
      {/* the one polite live region: a batch summary at most every 10 s. Portalled to <body>, beside any dialog, so it keeps
          announcing while the bell's panel (or the palette) makes the page inert (modal.ts leaves live regions alone). */}
      {mounted
        ? createPortal(
            <div className="sr-only" aria-live="polite" aria-atomic="true" data-live="notifications">
              {spoken}
            </div>,
            document.body,
          )
        : null}
      {toast && !open ? (
        <div className="toast" key={toast.key}>
          <Icon name="bell" size={15} />
          <span className="toast-t">{toast.text}</span>
          <button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => setToast(null)}>
            <Icon name="x" size={14} />
          </button>
        </div>
      ) : null}
      {open
        ? createPortal(
            <div className="bell-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
              <div className="bell-panel" role="dialog" aria-modal="true" aria-labelledby={`${uid}-t`} ref={panel}>
                <div className="bell-h">
                  <h2 id={`${uid}-t`} className="bell-title">Notifications</h2>
                  <button type="button" className="icon-btn" aria-label="Close notifications" onClick={close} data-autofocus>
                    <Icon name="x" size={16} />
                  </button>
                </div>
                <p className={`bell-status ${status}`}>
                  <span className={`bell-dot ${status}`} aria-hidden />
                  {statusText}
                </p>
                <section aria-labelledby={`${uid}-a`}>
                  <h3 id={`${uid}-a`} className="bell-sh">
                    Alerts
                  </h3>
                  {alerts === null ? (
                    <p className="bell-empty">Alerts could not be read just now.</p>
                  ) : alertList.length === 0 ? (
                    <p className="bell-empty">Nothing needs attention: no rate is about to lapse and no escalation is waiting too long.</p>
                  ) : (
                    <ul className="bell-list">
                      {alertList.map((a) => (
                        <li key={a.key}>
                          <Link href={a.href} onClick={() => setOpen(false)} className={`bell-item ${a.tone}`}>
                            <Icon name={a.key.startsWith("snapshot") ? "grid" : "alert"} size={15} />
                            <span>
                              <b>{a.title}</b>
                              <small>{a.detail}</small>
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
                <section aria-labelledby={`${uid}-l`}>
                  <h3 id={`${uid}-l`} className="bell-sh">
                    Since you opened this tab
                  </h3>
                  {feed.length === 0 ? (
                    <p className="bell-empty">New requests, quotes ready for review and escalations appear here as they happen.</p>
                  ) : (
                    <ul className="bell-list">
                      {feed.map((f) => (
                        <li key={f.key}>
                          <Link href={`/inbox?sel=${f.requestId}`} onClick={() => setOpen(false)} className={`bell-item ${f.kind === "escalated" ? "warn" : "acc"}`}>
                            <Icon name={f.kind === "new" ? "mail" : f.kind === "escalated" ? "alert" : "check"} size={15} />
                            <span>
                              <b>{f.subject ?? "(no subject)"}</b>
                              <small>
                                {KIND_TEXT[f.kind]} · <time dateTime={f.at}>{new Date(f.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</time>
                              </small>
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
                <div className="bell-f">
                  <button type="button" className="btn small" onClick={() => void toggleDesktop()} aria-pressed={desktop} disabled={permission === "denied" || permission === "unsupported"}>
                    <Icon name="bell" size={13} />
                    {desktop ? "Desktop notifications on" : "Turn on desktop notifications"}
                  </button>
                  <small>
                    {permission === "denied"
                      ? "Your browser blocks notifications for this site."
                      : permission === "unsupported"
                        ? "This browser does not offer notifications."
                        : "Only while this tab is in the background; they show counts, never a customer's subject."}
                  </small>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
