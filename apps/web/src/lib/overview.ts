/**
 * The Overview home (dashboard Stage 3): its figures come from overview_kpis (migration 0043), a tenant-scoped,
 * role-checked SECURITY DEFINER RPC that returns aggregates only — counts, medians and the AI spend, per day in the
 * company's time zone. Nothing here aggregates rows: the page receives the database's figures, this parser keeps exactly
 * the keys it knows (an allowlist, so a key the payload should never carry stops here — overview.test.ts), and the
 * helpers below only format, scale and compare those figures. The parser fails closed on the payload's shape, but one
 * bad list row is dropped and one bad figure clamped — never the whole page. A comparison with the previous period is
 * shown only when it is honest: the previous period has data and was fully recorded (`delta`). Structural client type,
 * like dashboard.ts.
 */
import { reasonLabel } from "./format";
import { TIME_ZONE_NAME } from "./time-zone";

export const PERIODS = [7, 30, 90] as const;
export type Period = (typeof PERIODS)[number];
export const DEFAULT_PERIOD: Period = 30;

/** `?period=7d|30d|90d` → the period; anything else is the default (the RPC refuses any other value). */
export function parsePeriod(raw: string | string[] | undefined): Period {
  const s = Array.isArray(raw) ? raw[0] : raw;
  const m = s === undefined ? null : /^(7|30|90)d$/.exec(s);
  return m ? (Number(m[1]) as Period) : DEFAULT_PERIOD;
}

export function periodHref(p: Period): string {
  return `/?period=${p}d`;
}

// ── the RPC's payload ────────────────────────────────────────────────────────────────────────────────────────
export interface DayCount { day: string; received: number; quoted: number; escalated: number; other: number }
export interface DaySpend { day: string; usd: number; runs: number }
export interface Median { median_seconds: number | null; n: number; previous_median_seconds: number | null; previous_n: number }
export interface AwaitingItem { id: string; subject: string | null; received_at: string; ready_at: string | null; mode: string | null; flagged: boolean }
export interface Outcomes {
  quoted: number; awaiting_review: number; sending: number; sent: number; escalated: number; error: number; in_progress: number;
  previous_quoted: number; previous_escalated: number;
}
export interface Overview {
  /** tz: the company's IANA time zone, whose calendar days the figures use. */
  period: { days: Period; tz: string; from: string; to: string; as_of: string; previous_from: string; previous_to: string };
  coverage: { first_request_at: string | null; first_spend_at: string | null };
  requests: { total: number; previous: number; by_day: DayCount[] };
  outcomes: Outcomes;
  /** oldest_ready_at: the earliest draft-ready time of every waiting request (their receipt when none is recorded). */
  awaiting: { now: number; oldest_ready_at: string | null; items: AwaitingItem[] };
  time_to_quote: Median;
  time_to_approval: Median;
  escalation_reasons: { reason: string | null; n: number }[];
  injections: { flagged: number; previous: number };
  spend: {
    total_usd: number; runs: number; previous_usd: number; previous_runs: number; month: string; month_to_date_usd: number;
    by_day: DaySpend[]; caps: { daily_usd: number | null; monthly_usd: number | null };
  };
  modes: { mode: string | null; n: number }[];
}

/** The longest subject the RPC sends, in characters (code points — Postgres left() counts them so). */
export const SUBJECT_MAX = 160;

class Untrusted extends Error {}
const fail = (): never => {
  throw new Untrusted();
};
const obj = (x: unknown): Record<string, unknown> => (typeof x === "object" && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : fail());
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : fail());
const count = (x: unknown): number => (typeof x === "number" && Number.isInteger(x) && x >= 0 ? x : fail());
/** An amount: a number is required; a negative or non-finite one (bad data) reads 0 rather than failing the page. */
const usd = (x: unknown): number => (typeof x === "number" ? (Number.isFinite(x) && x > 0 ? x : 0) : fail());
/** A stored cap: a positive finite amount, else none. */
const cap = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) && x > 0 ? x : null);
/** A duration: a negative or non-finite one reads none. */
const secondsOrNull = (x: unknown): number | null => (x === null ? null : typeof x === "number" ? (Number.isFinite(x) && x >= 0 ? x : null) : fail());
const day = (x: unknown): string => (typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : fail());
const instant = (x: unknown): string => (typeof x === "string" && /^\d{4}-\d{2}-\d{2}T/.test(x) && !Number.isNaN(Date.parse(x)) ? x : fail());
const instantOrNull = (x: unknown): string | null => (x === null || x === undefined ? null : instant(x));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (x: unknown): string => (typeof x === "string" && UUID.test(x) ? x : fail());
const mode = (x: unknown): string | null => (x === null ? null : typeof x === "string" && /^[A-Z]{2,6}$/.test(x) ? x : fail());
const reason = (x: unknown): string | null => (x === null ? null : typeof x === "string" && /^[a-z][a-z_]{0,59}$/.test(x) ? x : fail());
/** A subject: clipped to SUBJECT_MAX characters (code points), as the database clips it. */
const text = (x: unknown): string | null => (x === null ? null : typeof x === "string" ? [...x].slice(0, SUBJECT_MAX).join("") : fail());
const bool = (x: unknown): boolean => (typeof x === "boolean" ? x : fail());
const period = (x: unknown): Period => ((PERIODS as readonly unknown[]).includes(x) ? (x as Period) : fail());
const zone = (x: unknown): string => (typeof x === "string" && TIME_ZONE_NAME.test(x) ? x : fail());

/** A list's rows, each read on its own: a row that does not parse is dropped, the list and the page are kept. */
function rows<T>(x: unknown, read: (r: Record<string, unknown>) => T): T[] {
  const out: T[] = [];
  for (const e of arr(x)) {
    try {
      out.push(read(obj(e)));
    } catch (err) {
      if (!(err instanceof Untrusted)) throw err;
    }
  }
  return out;
}

function median(x: unknown): Median {
  const m = obj(x);
  return { median_seconds: secondsOrNull(m.median_seconds), n: count(m.n), previous_median_seconds: secondsOrNull(m.previous_median_seconds), previous_n: count(m.previous_n) };
}

/** The RPC's payload, keeping only the keys this page knows; null when its shape is wrong (fail closed). */
export function parseOverview(x: unknown): Overview | null {
  try {
    const o = obj(x);
    const p = obj(o.period);
    const days = period(p.days);
    const cov = obj(o.coverage);
    const req = obj(o.requests);
    const out = obj(o.outcomes);
    const wait = obj(o.awaiting);
    const inj = obj(o.injections);
    const sp = obj(o.spend);
    const caps = obj(sp.caps);
    const byDay = arr(req.by_day).map((d) => {
      const r = obj(d);
      return { day: day(r.day), received: count(r.received), quoted: count(r.quoted), escalated: count(r.escalated), other: count(r.other) };
    });
    const spendByDay = arr(sp.by_day).map((d) => {
      const r = obj(d);
      return { day: day(r.day), usd: usd(r.usd), runs: count(r.runs) };
    });
    if (byDay.length !== days || spendByDay.length !== days) fail();
    const month = typeof sp.month === "string" && /^\d{4}-\d{2}$/.test(sp.month) ? sp.month : fail();
    return {
      period: { days, tz: zone(p.tz), from: day(p.from), to: day(p.to), as_of: instant(p.as_of), previous_from: instant(p.previous_from), previous_to: instant(p.previous_to) },
      coverage: { first_request_at: instantOrNull(cov.first_request_at), first_spend_at: instantOrNull(cov.first_spend_at) },
      requests: { total: count(req.total), previous: count(req.previous), by_day: byDay },
      outcomes: {
        quoted: count(out.quoted), awaiting_review: count(out.awaiting_review), sending: count(out.sending), sent: count(out.sent),
        escalated: count(out.escalated), error: count(out.error), in_progress: count(out.in_progress),
        previous_quoted: count(out.previous_quoted), previous_escalated: count(out.previous_escalated),
      },
      awaiting: {
        now: count(wait.now),
        oldest_ready_at: instantOrNull(wait.oldest_ready_at),
        items: rows(wait.items, (r) => ({ id: uuid(r.id), subject: text(r.subject), received_at: instant(r.received_at), ready_at: instantOrNull(r.ready_at), mode: mode(r.mode), flagged: bool(r.flagged) })),
      },
      time_to_quote: median(o.time_to_quote),
      time_to_approval: median(o.time_to_approval),
      escalation_reasons: rows(o.escalation_reasons, (r) => ({ reason: reason(r.reason), n: count(r.n) })),
      injections: { flagged: count(inj.flagged), previous: count(inj.previous) },
      spend: {
        total_usd: usd(sp.total_usd), runs: count(sp.runs), previous_usd: usd(sp.previous_usd), previous_runs: count(sp.previous_runs),
        month, month_to_date_usd: usd(sp.month_to_date_usd), by_day: spendByDay,
        caps: { daily_usd: cap(caps.daily_usd), monthly_usd: cap(caps.monthly_usd) },
      },
      modes: rows(o.modes, (r) => ({ mode: mode(r.mode), n: count(r.n) })),
    };
  } catch (e) {
    if (e instanceof Untrusted) return null;
    throw e;
  }
}


export interface OverviewReader {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}

/** The caller's tenant's overview for the period. Throws the RPC's error, or when the payload cannot be trusted. */
export async function readOverview(client: OverviewReader, days: Period): Promise<Overview> {
  const { data, error } = await client.rpc("overview_kpis", { p_days: days });
  if (error) throw error;
  const o = parseOverview(data);
  if (!o || o.period.days !== days) throw new Error("The overview could not be read: the database returned figures this page does not recognise.");
  return o;
}

// ── comparisons ──────────────────────────────────────────────────────────────────────────────────────────────
export type Delta =
  | { kind: "shown"; diff: number; direction: "up" | "down" | "same"; tone: "good" | "bad" | "neutral" }
  | { kind: "none"; reason: "no-previous-data" | "not-recorded" | "no-current" };

/**
 * Current against the previous period, only when that is honest: the previous period has data (`previousSamples` —
 * requests, timed drafts, spend rows — above zero) and the tenant's records began before it did (else it would compare
 * against a partial period). `better` says which way is good; "neither" never colours the change.
 */
export function delta(x: {
  current: number | null; previous: number | null; previousSamples: number; recordedSince: string | null; previousFrom: string;
  better: "up" | "down" | "neither";
}): Delta {
  if (x.current === null) return { kind: "none", reason: "no-current" };
  if (x.previousSamples <= 0 || x.previous === null) return { kind: "none", reason: "no-previous-data" };
  if (x.recordedSince === null || Date.parse(x.recordedSince) > Date.parse(x.previousFrom)) return { kind: "none", reason: "not-recorded" };
  const diff = x.current - x.previous;
  const direction = diff > 0 ? "up" : diff < 0 ? "down" : "same";
  const tone = direction === "same" || x.better === "neither" ? "neutral" : (direction === "up") === (x.better === "up") ? "good" : "bad";
  return { kind: "shown", diff, direction, tone };
}

const MINUS = "−";
/** "+7 vs previous 7 days" (a true minus sign), "No change …", or why there is nothing to compare; null: say nothing. */
export function deltaText(d: Delta, days: Period, format: (magnitude: number) => string): string | null {
  if (d.kind === "none") {
    if (d.reason === "no-previous-data") return `Nothing in the previous ${days} days to compare`;
    if (d.reason === "not-recorded") return `No full previous ${days} days to compare yet`;
    return null;
  }
  if (d.direction === "same") return `No change vs previous ${days} days`;
  return `${d.direction === "up" ? "+" : MINUS}${format(Math.abs(d.diff))} vs previous ${days} days`;
}

// ── scales ───────────────────────────────────────────────────────────────────────────────────────────────────
const tidy = (n: number) => Number(n.toPrecision(12));

/** Ticks from zero to a round top at or above `max`, about four intervals (whole steps for counts); never empty. */
export function niceTicks(max: number, opts: { integer?: boolean; count?: number } = {}): { top: number; ticks: number[] } {
  if (!(max > 0)) return { top: 1, ticks: [0, 1] };
  const raw = max / (opts.count ?? 4);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const steps = opts.integer ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10];
  let step = tidy(steps.find((s) => s >= norm)! * mag);
  if (opts.integer) step = Math.max(1, Math.ceil(step));
  const n = Math.ceil(tidy(max / step));
  return { top: tidy(n * step), ticks: Array.from({ length: n + 1 }, (_, i) => tidy(i * step)) };
}

/**
 * The spend chart's scale with the stored daily cap: on the scale when the cap is within half again of the highest day
 * (or a day went over it); otherwise the scale stays the data's and the cap is named above it, with the highest day's
 * share of it — a far-off cap would flatten every bar.
 */
export function capScale(dataMax: number, cap: number | null):
  { top: number; ticks: number[]; cap: null | { placement: "inside"; at: number } | { placement: "above"; share: number } } {
  if (cap === null || !(cap > 0)) return { ...niceTicks(dataMax), cap: null };
  if (dataMax > 0 && cap <= dataMax * 1.5) {
    const s = niceTicks(Math.max(dataMax, cap));
    return { ...s, cap: { placement: "inside", at: cap / s.top } };
  }
  return { ...niceTicks(dataMax), cap: { placement: "above", share: dataMax / cap } };
}

/** Which of `n` days get an x label: the first, the last, and every `ceil(n / max)`-th between, none within a step of the last. */
export function axisLabels(n: number, max: number): number[] {
  if (n <= 0) return [];
  const step = Math.max(1, Math.ceil(n / max));
  const xs: number[] = [];
  for (let i = 0; i < n - 1; i += step) if (i <= n - 1 - step || i === 0) xs.push(i);
  return [...xs, n - 1];
}

/** The x labels of a wide card (about seven) and of a narrow one: every other wide label and the last — a subset, so
 *  hiding the rest on a narrow card never leaves two labels on top of each other. */
export function axisLabelSets(n: number): { wide: number[]; narrow: number[] } {
  const wide = axisLabels(n, 7);
  const narrow = wide.filter((_, j) => j % 2 === 0 && j < wide.length - 1);
  return { wide, narrow: [...narrow, n - 1] };
}

// ── formatting ───────────────────────────────────────────────────────────────────────────────────────────────
export const formatCount = (n: number) => n.toLocaleString("en-US");

/** A part's share, rounded; a part that is neither nothing nor everything never reads 0 % or 100 %. null: no whole. */
export function formatShare(part: number, whole: number): string | null {
  if (!(whole > 0)) return null;
  const pct = (part / whole) * 100;
  if (pct > 0 && pct < 1) return "<1%";
  if (pct > 99 && pct < 100) return ">99%";
  return `${Math.round(pct)}%`;
}

/** "<1 s", "42 s", "30 min", "1 h 05 min", "2 d 8 h"; "—" when there is no figure. */
export function formatDuration(seconds: number | null): string {
  if (seconds === null) return "—";
  if (seconds < 0.5) return "<1 s";
  if (seconds < 59.5) return `${Math.round(seconds)} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
  const hours = Math.round(seconds / 3600);
  return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

/** US dollars: four decimals under a dollar (the estimates are small), two to a thousand, whole above. */
export function formatUsd(n: number, opts: { signed?: boolean } = {}): string {
  const a = Math.abs(n);
  const body = a === 0 ? "0.00" : a < 1 ? a.toFixed(4) : a < 1000 ? a.toFixed(2) : a.toLocaleString("en-US", { maximumFractionDigits: 0 });
  const sign = opts.signed && n !== 0 ? (n > 0 ? "+" : MINUS) : n < 0 ? MINUS : "";
  return `${sign}$${body}`;
}

/** The decimal places of a tidy number (2.5 → 1, 0.025 → 3, 500 → 0). */
const decimalsOf = (n: number): number => {
  const s = tidy(n).toFixed(12).replace(/0+$/, "");
  return s.length - s.indexOf(".") - 1;
};

/** A dollar tick or a set amount (a cap): as many decimals as its step has — so every label equals its tick — and at
 *  least cents when the step is below a dollar; "$0" at zero. */
export function formatUsdTick(n: number, step: number): string {
  if (n === 0) return "$0";
  const decimals = Math.max(decimalsOf(step), step < 1 ? 2 : 0);
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** A UTC calendar day as the RPC buckets it: "24 Nov", long "Tue 24 Nov 2026", weekday "Tue". */
export function dayLabel(iso: string, style: "short" | "long" | "weekday" = "short"): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  const wd = WEEKDAYS[d.getUTCDay()]!;
  if (style === "weekday") return wd;
  const short = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  return style === "long" ? `${wd} ${short} ${d.getUTCFullYear()}` : short;
}

/** An instant as the company's clock shows it: "29 Nov 2026, 15:00 (Europe/Amsterdam)". */
export function stampIn(iso: string, zone: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: zone, day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(d)
      .map((p) => [p.type, p.value]),
  );
  return `${Number(parts.day)} ${MONTHS[Number(parts.month) - 1]} ${parts.year}, ${parts.hour}:${parts.minute} (${zone})`;
}

/** How long since `fromIso`, at the server's as-of: "just now", "12 min", "3 h", "10 d". */
export function ageText(fromIso: string, asOfIso: string): string {
  const s = Math.max(0, (Date.parse(asOfIso) - Date.parse(fromIso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  return `${Math.floor(s / 86400)} d`;
}

const MODE_LABEL: Record<string, string> = {
  FCL: "Ocean FCL", LCL: "Ocean LCL", BARGE: "Barge", RAIL: "Rail", AIR: "Air", LTL: "Road LTL (groupage)", FTL: "Road FTL (full truck)",
};
/** A quote's mode as people say it; a v1 rate-card quote stored no mode. */
export function modeLabel(m: string | null): string {
  return m === null ? "Mode not recorded (rate card)" : (MODE_LABEL[m] ?? m);
}

/** An escalation reason's label (the shared labels, format.ts); none recorded says so. */
export function escalationLabel(r: string | null): string {
  return r === null ? "No reason recorded" : reasonLabel(r);
}

export type EmptyKind = "requests" | "outcomes" | "reasons" | "modes" | "spend" | "awaiting";
/** Why a chart or list is empty, naming the period. */
export function emptyCopy(kind: EmptyKind, days: Period): string {
  switch (kind) {
    case "requests":
      return `No requests in the last ${days} days.`;
    case "outcomes":
      return `Nothing was received in the last ${days} days, so there is nothing to split.`;
    case "reasons":
      return `No escalations in the last ${days} days.`;
    case "modes":
      return `No quotes in the last ${days} days.`;
    case "spend":
      return `No AI spend recorded in the last ${days} days.`;
    case "awaiting":
      return "Nothing is waiting for review.";
  }
}

// ── the KPI row ──────────────────────────────────────────────────────────────────────────────────────────────
export interface KpiTile {
  key: "received" | "awaiting" | "quoted" | "to_quote" | "to_approval" | "injections";
  label: string;
  value: string;
  context: string;
  /** The comparison sentence, or why there is none; null when nothing is said. */
  delta: string | null;
  /** A shown comparison's change alone ("+7", "−4 pts", "±0"), for the chip beside the value; null otherwise. */
  change: string | null;
  /** Shown deltas only: good / bad / neutral (never colour alone: the sentence carries the sign). */
  tone: "good" | "bad" | "neutral" | null;
  direction: "up" | "down" | "same" | null;
  href?: string;
}

const plural = (n: number, one: string, many = `${one}s`) => `${formatCount(n)} ${n === 1 ? one : many}`;

/** The six headline figures with their context and an honest delta (counts by amount, times by duration, the
 *  quote share by percentage points of the shown, rounded figures). */
export function kpiTiles(o: Overview): KpiTile[] {
  const days = o.period.days;
  const since = o.coverage.first_request_at;
  const from = o.period.previous_from;
  const tile = (t: Omit<KpiTile, "delta" | "change" | "tone" | "direction">, d: Delta | null, fmt: (n: number) => string): KpiTile => ({
    ...t,
    delta: d ? deltaText(d, days, fmt) : null,
    change: d?.kind !== "shown" ? null : d.direction === "same" ? "±0" : `${d.direction === "up" ? "+" : MINUS}${fmt(Math.abs(d.diff))}`,
    tone: d?.kind === "shown" ? d.tone : null,
    direction: d?.kind === "shown" ? d.direction : null,
  });

  const today = o.requests.by_day.at(-1)?.received ?? 0;
  const decided = o.outcomes.quoted + o.outcomes.escalated;
  const prevDecided = o.outcomes.previous_quoted + o.outcomes.previous_escalated;
  const pct = decided > 0 ? (o.outcomes.quoted / decided) * 100 : null;
  const prevPct = prevDecided > 0 ? (o.outcomes.previous_quoted / prevDecided) * 100 : null;
  // the change agrees with the shown rates: whole points between whole shown rates; the exact difference when either is
  // shown as "<1%" or ">99%" (formatShare), so 0.4% against 0% is "+<1 pt", never "±0"
  const inBand = (p: number | null) => p !== null && ((p > 0 && p < 1) || (p > 99 && p < 100));
  const [rate, prevRate] = inBand(pct) || inBand(prevPct) ? [pct, prevPct] : [pct === null ? null : Math.round(pct), prevPct === null ? null : Math.round(prevPct)];
  const points = (n: number) => (n > 0 && n < 1 ? "<1 pt" : Math.round(n) === 1 ? "1 pt" : `${Math.round(n)} pts`);
  const q = o.time_to_quote;
  const a = o.time_to_approval;

  return [
    tile({ key: "received", label: "Requests received", value: formatCount(o.requests.total), context: `${formatCount(today)} today`, href: "/inbox" },
      delta({ current: o.requests.total, previous: o.requests.previous, previousSamples: o.requests.previous, recordedSince: since, previousFrom: from, better: "neither" }), formatCount),
    tile({
      key: "awaiting", label: "Awaiting review", value: formatCount(o.awaiting.now), href: "/inbox?f=awaiting",
      context: o.awaiting.now === 0 || !o.awaiting.oldest_ready_at ? "nothing waiting" : `oldest ready ${ageText(o.awaiting.oldest_ready_at, o.period.as_of)}`,
    }, null, formatCount),
    tile({
      key: "quoted", label: "Quote rate", value: pct === null ? "—" : `${formatShare(o.outcomes.quoted, decided)}`,
      context: decided === 0 ? "nothing quoted or escalated yet" : `of decided requests · ${formatCount(o.outcomes.quoted)} quoted, ${formatCount(o.outcomes.escalated)} escalated`,
    }, delta({ current: rate, previous: prevRate, previousSamples: prevDecided, recordedSince: since, previousFrom: from, better: "up" }), points),
    tile({ key: "to_quote", label: "Median time to quote", value: formatDuration(q.median_seconds), context: q.n === 0 ? "no draft ready in this period" : `median of ${plural(q.n, "draft")}` },
      delta({ current: q.median_seconds, previous: q.previous_median_seconds, previousSamples: q.previous_n, recordedSince: since, previousFrom: from, better: "down" }), formatDuration),
    tile({ key: "to_approval", label: "Median time to approval", value: formatDuration(a.median_seconds), context: a.n === 0 ? "no approval in this period" : `median of ${plural(a.n, "approval")}` },
      delta({ current: a.median_seconds, previous: a.previous_median_seconds, previousSamples: a.previous_n, recordedSince: since, previousFrom: from, better: "down" }), formatDuration),
    tile({ key: "injections", label: "Injections flagged", value: formatCount(o.injections.flagged), context: "requests the agent flagged", href: "/inbox?f=flagged" },
      delta({ current: o.injections.flagged, previous: o.injections.previous, previousSamples: o.requests.previous, recordedSince: since, previousFrom: from, better: "neither" }), formatCount),
  ];
}
