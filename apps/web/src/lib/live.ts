/**
 * How often a page re-renders from the server on its own (LiveRefresh). The review pages ("instant") refresh on every
 * Realtime change, with a 10 s safety net. The Overview ("calm") re-reads overview_kpis — an aggregate over the period
 * — so it refreshes at most every 30 s, and not at all while its tab is hidden (it catches up when shown).
 */
export interface LiveMode {
  /** The least time between two refreshes. */
  minMs: number;
  /** The safety-net interval, in case the Realtime socket drops. */
  safetyMs: number;
  /** Refresh only while the tab is visible. */
  onlyVisible: boolean;
}

export const LIVE = {
  instant: { minMs: 0, safetyMs: 10_000, onlyVisible: false },
  calm: { minMs: 30_000, safetyMs: 30_000, onlyVisible: true },
} as const satisfies Record<string, LiveMode>;

/** When to refresh after a change: 0 = now, n = in n ms (the earliest allowed moment), null = not while hidden. */
export function refreshDelay(x: { now: number; last: number; visible: boolean; mode: LiveMode }): number | null {
  if (x.mode.onlyVisible && !x.visible) return null;
  return Math.max(0, x.last + x.mode.minMs - x.now);
}
