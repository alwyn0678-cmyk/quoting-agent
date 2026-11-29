import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TariffModeSchema } from "../../../../packages/core/src/tariff/model.js";
import {
  DEFAULT_PERIOD, PERIODS, ageText, axisLabelSets, axisLabels, capScale, dayLabel, delta, deltaText, emptyCopy, formatCount, formatDuration, formatShare, formatUsd,
  formatUsdTick, kpiTiles, modeLabel, niceTicks, parseOverview, parsePeriod, periodHref, readOverview, stampIn, type Overview,
} from "./overview.js";
import { overviewSample } from "./overview.fixture.js";

const sample = overviewSample;
const parsed = (x: Record<string, unknown> = sample()): Overview => {
  const o = parseOverview(x);
  if (!o) throw new Error("the sample did not parse");
  return o;
};
const keysOf = (x: unknown): string[] =>
  typeof x !== "object" || x === null ? [] : Array.isArray(x) ? x.flatMap(keysOf) : Object.entries(x).flatMap(([k, v]) => [k, ...keysOf(v)]);

describe("overview — the period switch", () => {
  it("7, 30 or 90 days; 30 when absent or anything else (the RPC refuses any other value)", () => {
    expect(PERIODS).toEqual([7, 30, 90]);
    expect(DEFAULT_PERIOD).toBe(30);
    expect(["7d", "30d", "90d"].map(parsePeriod)).toEqual([7, 30, 90]);
    expect(parsePeriod(["90d", "7d"])).toBe(90);
    for (const raw of [undefined, "", "14d", "7", "7D", "-7d", "1e1d", " 7d", "7d ", "365d", "toString"]) expect(parsePeriod(raw), String(raw)).toBe(30);
  });
  it("each period is its own URL", () => {
    expect(PERIODS.map(periodHref)).toEqual(["/?period=7d", "/?period=30d", "/?period=90d"]);
  });
});

describe("overview — the RPC payload (an allowlist parser: fail closed)", () => {
  it("parses the RPC's shape", () => {
    const o = parsed();
    expect(o.period.days).toBe(7);
    expect(o.requests.by_day).toHaveLength(7);
    expect(o.spend.caps).toEqual({ daily_usd: 2.5, monthly_usd: 40 });
    expect(o.awaiting.items[1]).toEqual({ id: "0c430000-0000-4000-8000-0000000000a3", subject: "R3 groupage Venlo", received_at: "2026-11-25T13:00:00+00:00", ready_at: "2026-11-25T13:30:00+00:00", mode: "LTL", flagged: true });
  });

  it("never passes on a key outside the allowlist — an address, a body or an amount stays out even if the payload carried one", () => {
    const x = sample();
    (x.awaiting as { items: Record<string, unknown>[] }).items[0]!.from_email = "someone@example.com";
    (x.awaiting as { items: Record<string, unknown>[] }).items[0]!.total_minor = 777001;
    (x.outcomes as Record<string, unknown>).body = "secret";
    x.quotes = [{ total_minor: 1 }];
    const keys = keysOf(parsed(x));
    for (const k of ["from_email", "total_minor", "body", "quotes"]) expect(keys).not.toContain(k);
    expect(JSON.stringify(parsed(x))).not.toMatch(/@|777001|secret/);
  });

  it("keeps exactly the keys the SQL proof allowlists (dash_overview_kpis.sql) — the two contracts cannot drift apart", () => {
    const sql = readFileSync(join(__dirname, "../../../../supabase/tests/dash_overview_kpis.sql"), "utf8");
    const list = /v_allowed text\[\] := array\[([\s\S]*?)\];/.exec(sql)?.[1];
    expect(list).toBeDefined();
    const allowed = new Set([...list!.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!));
    expect(new Set(keysOf(parsed()))).toEqual(allowed);
  });

  it("refuses a payload it cannot trust as a whole: a missing part, a negative or fractional count, a day series of the wrong length, a bad date, a wrong type, an unknown zone", () => {
    const broken: ((x: Record<string, unknown>) => void)[] = [
      (x) => delete x.requests,
      (x) => ((x.requests as Record<string, unknown>).total = -1),
      (x) => ((x.requests as Record<string, unknown>).total = 1.5),
      (x) => ((x.requests as { by_day: unknown[] }).by_day.pop()),
      (x) => ((x.period as Record<string, unknown>).days = 14),
      (x) => ((x.period as Record<string, unknown>).tz = "<script>"),
      (x) => ((x.spend as { by_day: Record<string, unknown>[] }).by_day[0]!.day = "29/11/2026"),
      (x) => ((x.spend as Record<string, unknown>).total_usd = "0.17"),
      (x) => ((x.awaiting as Record<string, unknown>).items = "none"),
    ];
    for (const [i, breakIt] of broken.entries()) {
      const x = sample();
      breakIt(x);
      expect(parseOverview(x), `case ${i}`).toBeNull();
    }
    expect(parseOverview(null)).toBeNull();
    expect(parseOverview([])).toBeNull();
  });

  it("never fails the page on one bad item: a malformed list row is dropped, the rest of the page is kept", () => {
    const x = sample();
    (x.awaiting as { items: Record<string, unknown>[] }).items[0]!.id = "not-a-uuid";
    x.modes = [{ mode: "<b>FCL</b>", n: 1 }, { mode: "AIR", n: 2 }];
    x.escalation_reasons = [{ reason: "Not a code", n: 1 }, { reason: "low_confidence", n: 1 }];
    const o = parsed(x);
    expect(o.awaiting.items.map((i) => i.subject)).toEqual(["R3 groupage Venlo"]);
    expect(o.modes).toEqual([{ mode: "AIR", n: 2 }]);
    expect(o.escalation_reasons).toEqual([{ reason: "low_confidence", n: 1 }]);
    expect(o.requests.total).toBe(10);
  });

  it("a subject is counted in characters (code points), as the database clips it: 160 with an emoji is whole, a longer one is clipped", () => {
    const x = sample();
    const items = (x.awaiting as { items: Record<string, unknown>[] }).items;
    const s160 = `📦 ${"a".repeat(158)}`;
    expect([...s160]).toHaveLength(160);
    expect(s160.length).toBe(161); // UTF-16 units: the emoji is two
    items[0]!.subject = s160;
    items[1]!.subject = "b".repeat(170);
    const o = parsed(x);
    expect(o.awaiting.items[0]!.subject).toBe(s160);
    expect([...o.awaiting.items[1]!.subject!]).toHaveLength(160);
  });

  it("bad figures are clamped or dropped, never thrown at the page: a negative or infinite amount reads 0, a cap that is not a positive finite amount reads none, a negative time reads none", () => {
    const x = sample();
    (x.spend as Record<string, unknown>).total_usd = -0.5;
    (x.spend as { by_day: Record<string, unknown>[] }).by_day[1]!.usd = -1;
    (x.spend as Record<string, unknown>).caps = { daily_usd: 1e400, monthly_usd: -3 };
    (x.time_to_quote as Record<string, unknown>).median_seconds = -3;
    const o = parsed(x);
    expect(o.spend.total_usd).toBe(0);
    expect(o.spend.by_day[1]!.usd).toBe(0);
    expect(o.spend.caps).toEqual({ daily_usd: null, monthly_usd: null });
    expect(o.time_to_quote.median_seconds).toBeNull();
  });

  it("reads it through overview_kpis with the period's day count, and throws on an error or an untrusted payload", async () => {
    const calls: unknown[] = [];
    const client = (data: unknown, error: unknown = null) => ({ rpc: async (fn: string, args: unknown) => (calls.push([fn, args]), { data, error }) });
    expect((await readOverview(client(sample()), 7)).requests.total).toBe(10);
    expect(calls).toEqual([["overview_kpis", { p_days: 7 }]]);
    await expect(readOverview(client(null, { message: "boom" }), 7)).rejects.toMatchObject({ message: "boom" });
    await expect(readOverview(client({ nope: 1 }), 7)).rejects.toThrow(/could not be read/);
    // the server answered for another period than asked: refused, never shown under the wrong label
    await expect(readOverview(client(sample()), 30)).rejects.toThrow(/could not be read/);
  });
});

describe("overview — deltas only where honest", () => {
  const base = { previousFrom: "2026-11-16T00:00:00+00:00", recordedSince: "2026-11-09T12:00:00+00:00" };
  it("a delta when the previous period has data and was fully recorded", () => {
    expect(delta({ ...base, current: 10, previous: 3, previousSamples: 3, better: "neither" })).toEqual({ kind: "shown", diff: 7, direction: "up", tone: "neutral" });
    expect(delta({ ...base, current: 1800, previous: 600, previousSamples: 2, better: "down" })).toEqual({ kind: "shown", diff: 1200, direction: "up", tone: "bad" });
    expect(delta({ ...base, current: 300, previous: 600, previousSamples: 2, better: "down" })).toEqual({ kind: "shown", diff: -300, direction: "down", tone: "good" });
    expect(delta({ ...base, current: 0.9, previous: 0.6, previousSamples: 4, better: "up" })).toMatchObject({ kind: "shown", direction: "up", tone: "good" });
    expect(delta({ ...base, current: 4, previous: 4, previousSamples: 4, better: "up" })).toEqual({ kind: "shown", diff: 0, direction: "same", tone: "neutral" });
  });
  it("no delta when the previous period has no data", () => {
    expect(delta({ ...base, current: 10, previous: 0, previousSamples: 0, better: "neither" })).toEqual({ kind: "none", reason: "no-previous-data" });
    expect(delta({ ...base, current: 1800, previous: null, previousSamples: 0, better: "down" })).toEqual({ kind: "none", reason: "no-previous-data" });
  });
  it("no delta when the previous period began before anything was recorded (it would compare against a partial period)", () => {
    expect(delta({ ...base, recordedSince: "2026-11-20T09:00:00+00:00", current: 10, previous: 3, previousSamples: 3, better: "neither" })).toEqual({ kind: "none", reason: "not-recorded" });
    expect(delta({ ...base, recordedSince: null, current: 10, previous: 3, previousSamples: 3, better: "neither" })).toEqual({ kind: "none", reason: "not-recorded" });
  });
  it("no delta when there is nothing to compare now", () => {
    expect(delta({ ...base, current: null, previous: 600, previousSamples: 2, better: "down" })).toEqual({ kind: "none", reason: "no-current" });
  });
  it("says what it compares, with a true minus sign, or why there is no comparison", () => {
    const shown = delta({ ...base, current: 10, previous: 3, previousSamples: 3, better: "neither" });
    expect(deltaText(shown, 7, (n) => formatCount(n))).toBe("+7 vs previous 7 days");
    expect(deltaText(delta({ ...base, current: 1, previous: 3, previousSamples: 3, better: "neither" }), 30, formatCount)).toBe("−2 vs previous 30 days");
    expect(deltaText(delta({ ...base, current: 3, previous: 3, previousSamples: 3, better: "neither" }), 7, formatCount)).toBe("No change vs previous 7 days");
    expect(deltaText({ kind: "none", reason: "no-previous-data" }, 7, formatCount)).toBe("Nothing in the previous 7 days to compare");
    expect(deltaText({ kind: "none", reason: "not-recorded" }, 90, formatCount)).toBe("No full previous 90 days to compare yet");
    expect(deltaText({ kind: "none", reason: "no-current" }, 7, formatCount)).toBeNull();
  });
});

describe("overview — scales", () => {
  it("nice ticks from zero: whole numbers for counts, decimals for dollars, never empty", () => {
    expect(niceTicks(7, { integer: true })).toEqual({ top: 8, ticks: [0, 2, 4, 6, 8] });
    expect(niceTicks(3, { integer: true })).toEqual({ top: 3, ticks: [0, 1, 2, 3] });
    expect(niceTicks(1, { integer: true })).toEqual({ top: 1, ticks: [0, 1] });
    expect(niceTicks(0, { integer: true })).toEqual({ top: 1, ticks: [0, 1] });
    expect(niceTicks(100, { integer: true })).toEqual({ top: 100, ticks: [0, 50, 100] });
    expect(niceTicks(0.055)).toEqual({ top: 0.06, ticks: [0, 0.02, 0.04, 0.06] });
    expect(niceTicks(2.5)).toEqual({ top: 3, ticks: [0, 1, 2, 3] });
    expect(niceTicks(0)).toEqual({ top: 1, ticks: [0, 1] });
  });

  it("the daily cap: drawn on the scale when it is near the data (or a day went over it), named above the chart when it is far above", () => {
    expect(capScale(0.055, null)).toEqual({ top: 0.06, ticks: [0, 0.02, 0.04, 0.06], cap: null });
    expect(capScale(2, 2.5)).toEqual({ top: 3, ticks: [0, 1, 2, 3], cap: { placement: "inside", at: 2.5 / 3 } });
    expect(capScale(3.1, 2.5)).toMatchObject({ top: 4, cap: { placement: "inside", at: 2.5 / 4 } });
    expect(capScale(0.055, 2.5)).toEqual({ top: 0.06, ticks: [0, 0.02, 0.04, 0.06], cap: { placement: "above", share: 0.055 / 2.5 } });
    expect(capScale(0, 2.5)).toMatchObject({ cap: { placement: "above", share: 0 } });
  });

  it("x labels: every day of a week; for a month or a quarter the first, the last and evenly between, never crowding the last", () => {
    expect(axisLabels(7, 7)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(axisLabels(30, 6)).toEqual([0, 5, 10, 15, 20, 29]);
    expect(axisLabels(30, 3)).toEqual([0, 10, 29]);
    expect(axisLabels(90, 6)).toEqual([0, 15, 30, 45, 60, 89]);
    for (const [n, k] of [[7, 3], [30, 6], [90, 4]] as const) {
      const xs = axisLabels(n, k);
      expect(xs[0]).toBe(0);
      expect(xs.at(-1)).toBe(n - 1);
      expect(xs.length).toBeLessThanOrEqual(k + 1);
    }
  });

  it("a narrow card shows a subset of the wide card's labels (every other one, and the last), so none ever collide", () => {
    expect(axisLabelSets(7)).toEqual({ wide: [0, 1, 2, 3, 4, 5, 6], narrow: [0, 2, 4, 6] });
    expect(axisLabelSets(30)).toEqual({ wide: [0, 5, 10, 15, 20, 29], narrow: [0, 10, 20, 29] });
    for (const n of [7, 30, 90]) {
      const { wide, narrow } = axisLabelSets(n);
      expect(narrow.every((i) => wide.includes(i)), String(n)).toBe(true);
      expect(narrow.at(-1)).toBe(n - 1);
    }
  });
});

describe("overview — formatting", () => {
  it("counts with grouping; shares rounded, never 0% or 100% for a part that is neither", () => {
    expect(formatCount(1284)).toBe("1,284");
    expect(formatShare(5, 8)).toBe("63%");
    expect(formatShare(1, 400)).toBe("<1%");
    expect(formatShare(399, 400)).toBe(">99%");
    expect(formatShare(0, 4)).toBe("0%");
    expect(formatShare(4, 4)).toBe("100%");
    expect(formatShare(0, 0)).toBeNull();
  });
  it("durations as a person reads them", () => {
    expect([0.4, 42, 59.4, 60, 1800, 3599, 3600, 3900, 86399, 90000, 200000].map(formatDuration)).toEqual(
      ["<1 s", "42 s", "59 s", "1 min", "30 min", "1 h 00 min", "1 h 00 min", "1 h 05 min", "1 d 0 h", "1 d 1 h", "2 d 8 h"]);
    expect(formatDuration(null)).toBe("—");
  });
  it("dollars: four decimals under a dollar (directional estimates are small), two to a thousand, whole above", () => {
    expect([0, 0.176, 0.0005, 2.5, 40, 1234.5].map((n) => formatUsd(n))).toEqual(["$0.00", "$0.1760", "$0.0005", "$2.50", "$40.00", "$1,235"]);
    expect(formatUsd(-0.42, { signed: true })).toBe("−$0.4200");
    expect(formatUsd(1.5, { signed: true })).toBe("+$1.50");
  });
  it("dollar axis ticks carry the decimals their step has (2.5 → one, 0.025 → three), never fewer than cents below a dollar", () => {
    expect([0, 2.5, 5, 7.5, 10].map((n) => formatUsdTick(n, 2.5))).toEqual(["$0", "$2.5", "$5.0", "$7.5", "$10.0"]);
    expect([0.025, 0.05].map((n) => formatUsdTick(n, 0.025))).toEqual(["$0.025", "$0.050"]);
    expect([0, 0.1, 0.2, 0.3].map((n) => formatUsdTick(n, 0.1))).toEqual(["$0", "$0.10", "$0.20", "$0.30"]);
    expect(formatUsdTick(2000, 500)).toBe("$2,000");
    expect(formatUsdTick(0.25, 0.01)).toBe("$0.25");
  });
  it("every tick label equals its tick value, whatever the scale ($9, $0.09 and $0.009 highest days)", () => {
    for (const max of [9, 0.09, 0.009, 0.18, 250, 37.5]) {
      const { ticks } = niceTicks(max);
      const step = ticks[1]! - ticks[0]!;
      for (const t of ticks) expect(Number(formatUsdTick(t, step).replace(/[$,]/g, "")), `${max}: ${t}`).toBe(t);
    }
  });
  it("days in UTC, as the RPC buckets them", () => {
    expect(dayLabel("2026-11-24")).toBe("24 Nov");
    expect(dayLabel("2026-11-24", "long")).toBe("Tue 24 Nov 2026");
    expect(dayLabel("2026-03-01", "weekday")).toBe("Sun");
  });
  it("how long something has waited, from the server's as-of", () => {
    const asOf = "2026-11-29T14:00:00+00:00";
    expect(ageText("2026-11-29T13:59:40+00:00", asOf)).toBe("just now");
    expect(ageText("2026-11-29T13:48:00+00:00", asOf)).toBe("12 min");
    expect(ageText("2026-11-29T10:30:00+00:00", asOf)).toBe("3 h");
    expect(ageText("2026-11-19T12:15:00+00:00", asOf)).toBe("10 d");
  });
  it("every tariff mode has a label; a v1 rate-card quote has no stored mode and says so", () => {
    for (const m of TariffModeSchema.options) expect(modeLabel(m), m).not.toBe(m);
    expect(modeLabel("FCL")).toBe("Ocean FCL");
    expect(modeLabel("LTL")).toBe("Road LTL (groupage)");
    expect(modeLabel(null)).toBe("Mode not recorded (rate card)");
  });
});

describe("overview — empty states say why", () => {
  it("each names the period", () => {
    expect(emptyCopy("requests", 7)).toBe("No requests in the last 7 days.");
    expect(emptyCopy("reasons", 30)).toBe("No escalations in the last 30 days.");
    expect(emptyCopy("modes", 90)).toBe("No quotes in the last 90 days.");
    expect(emptyCopy("spend", 7)).toBe("No AI spend recorded in the last 7 days.");
    expect(emptyCopy("outcomes", 7)).toBe("Nothing was received in the last 7 days, so there is nothing to split.");
    expect(emptyCopy("awaiting", 7)).toBe("Nothing is waiting for review.");
  });
});

describe("overview — the KPI row", () => {
  it("states each figure with its context and an honest delta", () => {
    const tiles = kpiTiles(parsed());
    expect(tiles.map((t) => [t.key, t.value, t.delta])).toEqual([
      ["received", "10", "+7 vs previous 7 days"],
      ["awaiting", "3", null],
      ["quoted", "63%", "−4 pts vs previous 7 days"],
      ["to_quote", "30 min", "+20 min vs previous 7 days"],
      ["to_approval", "45 min", "+35 min vs previous 7 days"],
      ["injections", "2", "+1 vs previous 7 days"],
    ]);
    // the change alone, for the chip beside the value (the basis is stated once, above the row)
    expect(tiles.map((t) => t.change)).toEqual(["+7", null, "−4 pts", "+20 min", "+35 min", "+1"]);
    // the quote rate is of DECIDED requests (quoted ÷ quoted + escalated); the outcome card's shares are of all received
    expect(tiles.find((t) => t.key === "quoted")!.label).toBe("Quote rate");
    expect(tiles.find((t) => t.key === "quoted")!.context).toBe("of decided requests · 5 quoted, 3 escalated");
    expect(tiles.find((t) => t.key === "awaiting")!.context).toBe("oldest ready 10 d");
    expect(tiles.find((t) => t.key === "to_quote")!.context).toBe("median of 5 drafts");
    expect(tiles.find((t) => t.key === "to_quote")!.tone).toBe("bad");
    expect(tiles.find((t) => t.key === "received")!.tone).toBe("neutral");
  });

  it("an empty period: no figure is invented — dashes and the reason, no delta", () => {
    const x = sample();
    x.requests = { total: 0, previous: 0, by_day: (x.requests as { by_day: Record<string, unknown>[] }).by_day.map((d) => ({ ...d, received: 0, quoted: 0, escalated: 0, other: 0 })) };
    x.outcomes = { quoted: 0, awaiting_review: 0, sending: 0, sent: 0, escalated: 0, error: 0, in_progress: 0, previous_quoted: 0, previous_escalated: 0 };
    x.time_to_quote = { median_seconds: null, n: 0, previous_median_seconds: null, previous_n: 0 };
    x.time_to_approval = { median_seconds: null, n: 0, previous_median_seconds: null, previous_n: 0 };
    x.injections = { flagged: 0, previous: 0 };
    x.awaiting = { now: 0, items: [] };
    const tiles = kpiTiles(parsed(x));
    expect(tiles.map((t) => [t.key, t.value, t.delta])).toEqual([
      ["received", "0", "Nothing in the previous 7 days to compare"],
      ["awaiting", "0", null],
      ["quoted", "—", null],
      ["to_quote", "—", null],
      ["to_approval", "—", null],
      ["injections", "0", "Nothing in the previous 7 days to compare"],
    ]);
    expect(tiles.find((t) => t.key === "quoted")!.context).toBe("nothing quoted or escalated yet");
    expect(tiles.find((t) => t.key === "awaiting")!.context).toBe("nothing waiting");
    expect(tiles.find((t) => t.key === "to_quote")!.context).toBe("no draft ready in this period");
  });

  it("'oldest ready' is the oldest draft-ready time of the whole queue (the server's), not the first item's", () => {
    const x = sample();
    (x.awaiting as Record<string, unknown>).oldest_ready_at = "2026-11-17T14:00:00+00:00";
    expect(kpiTiles(parsed(x)).find((t) => t.key === "awaiting")!.context).toBe("oldest ready 12 d");
  });

  it("a sub-second change reads +<1 s, never +0 s", () => {
    const x = sample();
    x.time_to_quote = { median_seconds: 0.4, n: 5, previous_median_seconds: 0.1, previous_n: 2 };
    const t = kpiTiles(parsed(x)).find((k) => k.key === "to_quote")!;
    expect([t.value, t.change, t.delta]).toEqual(["<1 s", "+<1 s", "+<1 s vs previous 7 days"]);
  });

  it("the quote rate's change agrees with the shown rates: <1% vs 0% is +<1 pt, >99% vs 100% is −<1 pt, two rates that both show 63% are ±0", () => {
    const rate = (q: number, e: number, pq: number, pe: number) => {
      const x = sample();
      x.outcomes = { ...(x.outcomes as object), quoted: q, escalated: e, previous_quoted: pq, previous_escalated: pe };
      const t = kpiTiles(parsed(x)).find((k) => k.key === "quoted")!;
      return [t.value, t.change];
    };
    expect(rate(1, 249, 0, 4)).toEqual(["<1%", "+<1 pt"]);
    expect(rate(499, 1, 4, 0)).toEqual([">99%", "−<1 pt"]);
    expect(rate(5, 3, 634, 366)).toEqual(["63%", "±0"]);
    expect(rate(5, 3, 2, 1)).toEqual(["63%", "−4 pts"]);
    expect(rate(64, 36, 63, 37)).toEqual(["64%", "+1 pt"]);
  });
});

describe("overview — the company's time zone", () => {
  it("states the as-of in the company's zone", () => {
    expect(stampIn("2026-11-29T14:00:00+00:00", "Europe/Amsterdam")).toBe("29 Nov 2026, 15:00 (Europe/Amsterdam)");
    expect(stampIn("2026-07-01T14:00:00+00:00", "Europe/Amsterdam")).toBe("1 Jul 2026, 16:00 (Europe/Amsterdam)");
    expect(stampIn("2026-11-29T14:00:00+00:00", "UTC")).toBe("29 Nov 2026, 14:00 (UTC)");
  });
});
