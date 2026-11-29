"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "../../lib/supabase/client";
import { LIVE, refreshDelay } from "../../src/lib/live";

/**
 * Keeps the dashboard live without a manual browser refresh. Supabase Realtime (RLS-scoped to the
 * signed-in tenant via the session token) soft-refreshes the server components when a
 * `quote_requests` / `drafts` row changes — so inbound mail and the sent-status flip appear on their
 * own — with an interval as a safety net in case the Realtime socket drops. "instant" (the review pages)
 * refreshes on every change, every 10 s at the latest; "calm" (the Overview, whose figures are an
 * aggregate) at most every 30 s and only while the tab is visible (src/lib/live.ts). Renders nothing.
 */
export function LiveRefresh({ mode = "instant" }: { mode?: keyof typeof LIVE }) {
  const router = useRouter();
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
    // A hidden "calm" page catches up when it is shown again.
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - last >= m.safetyMs) refresh();
    };
    let channel: ReturnType<typeof supabase.channel> | undefined;
    let cancelled = false;

    void (async () => {
      // Hand the user's JWT to Realtime so postgres_changes are RLS-filtered to their tenant.
      const { data } = await supabase.auth.getSession();
      // Unmounted while awaiting (StrictMode's mount→unmount→mount) — don't leak a channel.
      if (cancelled) return;
      const token = data.session?.access_token;
      if (token) supabase.realtime.setAuth(token);
      // The browser client is a singleton and channel(topic) returns an EXISTING channel for a
      // topic, so a shared name hands a remount the already-subscribed channel (→ `.on` throws).
      channel = supabase
        .channel(`dashboard-live-${crypto.randomUUID()}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "quote_requests" }, refresh)
        .on("postgres_changes", { event: "*", schema: "public", table: "drafts" }, refresh)
        .subscribe();
    })();

    const id = setInterval(refresh, m.safetyMs);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      clearInterval(id);
      if (pending !== undefined) clearTimeout(pending);
      document.removeEventListener("visibilitychange", onVisible);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [router, mode]);

  return null;
}
