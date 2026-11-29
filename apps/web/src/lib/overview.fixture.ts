/** The SQL proof's fixture (supabase/tests/dash_overview_kpis.sql, tenant A) as overview_kpis returns it for 7 days,
 *  today = 2026-11-29, in Europe/Amsterdam — shared by the Overview's lib and card tests (a fresh object on every call). */
export function overviewSample(): Record<string, unknown> {
  const day = (o: number) => `2026-11-${String(29 - o).padStart(2, "0")}`;
  const at = (o: number, t: string) => `${day(o)}T${t}+00:00`;
  return {
    period: { days: 7, tz: "Europe/Amsterdam", from: day(6), to: day(0), as_of: "2026-11-29T14:00:00+00:00", previous_from: "2026-11-16T00:00:00+00:00", previous_to: "2026-11-22T14:00:00+00:00" },
    coverage: { first_request_at: at(20, "12:00:00"), first_spend_at: at(20, "12:05:00") },
    requests: {
      total: 10,
      previous: 3,
      by_day: [[6, 0, 0, 0, 0], [5, 1, 1, 0, 0], [4, 2, 2, 0, 0], [3, 2, 0, 2, 0], [2, 2, 1, 1, 0], [1, 2, 1, 0, 1], [0, 1, 0, 0, 1]].map(([o, r, q, e, x]) => ({ day: day(o!), received: r, quoted: q, escalated: e, other: x })),
    },
    outcomes: { quoted: 5, awaiting_review: 3, sending: 1, sent: 1, escalated: 3, error: 1, in_progress: 1, previous_quoted: 2, previous_escalated: 1 },
    awaiting: {
      now: 3,
      oldest_ready_at: at(10, "12:15:00"),
      items: [
        { id: "0c430000-0000-4000-8000-0000000000b2", subject: "P2 oldest waiting", received_at: at(10, "12:00:00"), ready_at: at(10, "12:15:00"), mode: "LCL", flagged: false },
        { id: "0c430000-0000-4000-8000-0000000000a3", subject: "R3 groupage Venlo", received_at: at(4, "13:00:00"), ready_at: at(4, "13:30:00"), mode: "LTL", flagged: true },
      ],
    },
    time_to_quote: { median_seconds: 1800, n: 5, previous_median_seconds: 600, previous_n: 2 },
    time_to_approval: { median_seconds: 2700, n: 2, previous_median_seconds: 600, previous_n: 1 },
    escalation_reasons: [{ reason: "out_of_scope_cargo", n: 2 }, { reason: "low_confidence", n: 1 }],
    injections: { flagged: 2, previous: 1 },
    spend: {
      total_usd: 0.176, runs: 9, previous_usd: 0.6, previous_runs: 3, month: "2026-11", month_to_date_usd: 1.176,
      by_day: [[6, 0, 0], [5, 0.01, 1], [4, 0.05, 2], [3, 0.013, 2], [2, 0.048, 2], [1, 0.055, 2], [0, 0, 0]].map(([o, u, n]) => ({ day: day(o!), usd: u, runs: n })),
      caps: { daily_usd: 2.5, monthly_usd: 40 },
    },
    modes: [{ mode: "FCL", n: 3 }, { mode: "AIR", n: 1 }, { mode: "LTL", n: 1 }],
  };
}
