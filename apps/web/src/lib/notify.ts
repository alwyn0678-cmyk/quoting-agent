/**
 * Live notifications (dashboard Stage 5): what the shell's bell, its toast and its one polite live region say when
 * Realtime delivers a change. Realtime checks every change against the subscriber's RLS (0045 §7), so only the member's
 * own company's rows arrive; the dashboard subscribes to INSERTs (Realtime does not RLS-check DELETE events). A new
 * request is a quote_requests INSERT; "ready for review", "escalated" and a teammate's approval are audit_log transition
 * INSERTs. Nothing here reads an email's body; a subject is the sender's words, kept as text and cut to 160 characters.
 * Never over-announce: events are batched into one summary, and the live region speaks at most once per ANNOUNCE_GAP_MS
 * (later events wait and are merged). A browser notification only when the user opted in, the browser granted it and the
 * tab is hidden — and it names counts, never a subject (a lock screen shows it).
 */

export type LiveEvent =
  | { kind: "new"; requestId: string; subject: string | null }
  | { kind: "ready"; requestId: string; subject: string | null }
  | { kind: "escalated"; requestId: string; subject: string | null; reason?: string | null }
  | { kind: "approved"; requestId: string; subject: string | null };

/** Events within this window become one summary. */
export const BATCH_MS = 1_500;
/** The live region speaks at most once per this gap. */
export const ANNOUNCE_GAP_MS = 10_000;
/** The bell keeps this many live entries. */
export const FEED_MAX = 30;

const obj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const recordOf = (payload: unknown) => (obj(payload) && obj(payload.new) ? payload.new : null);

/** A quote_requests INSERT → a new request. */
export function eventFromRequestInsert(payload: unknown): LiveEvent | null {
  const r = recordOf(payload);
  if (!r || typeof r.id !== "string" || r.id === "") return null;
  return { kind: "new", requestId: r.id, subject: typeof r.subject === "string" ? r.subject.slice(0, 160) : null };
}

/** An audit_log INSERT → ready for review, escalated, or approved by a teammate; anything else → null. */
export function eventFromAuditInsert(payload: unknown, me: string | null): LiveEvent | null {
  const r = recordOf(payload);
  if (!r || r.event !== "transition" || typeof r.request_id !== "string" || !obj(r.detail)) return null;
  const { from, to, reason } = r.detail;
  const base = { requestId: r.request_id, subject: null };
  if (to === "awaiting_review" && from !== "sending") return { kind: "ready", ...base };
  if (to === "escalated") return { kind: "escalated", ...base, reason: typeof reason === "string" && /^[a-z][a-z0-9_]{0,59}$/.test(reason) ? reason : null };
  if (to === "sending" && r.actor_type === "user" && r.actor_uid !== me) return { kind: "approved", ...base };
  return null;
}

const ORDER: LiveEvent["kind"][] = ["new", "ready", "escalated", "approved"];
const NOUN: Record<LiveEvent["kind"], (n: number) => string> = {
  new: (n) => `${n} new request${n === 1 ? "" : "s"}`,
  ready: (n) => `${n} ready for review`,
  escalated: (n) => `${n} escalated`,
  approved: (n) => `${n} approved by a teammate`,
};
const unique = (events: LiveEvent[]) => [...new Map(events.map((e) => [`${e.kind}:${e.requestId}`, e])).values()];

function counts(events: LiveEvent[]): string {
  const u = unique(events);
  return ORDER.map((k) => [k, u.filter((e) => e.kind === k).length] as const).filter(([, n]) => n > 0).map(([k, n]) => NOUN[k](n)).join(" · ");
}

/** One line for a batch: a single event reads as itself, several as counts. */
export function batchSummary(events: LiveEvent[]): string | null {
  const u = unique(events);
  if (u.length === 0) return null;
  if (u.length === 1) {
    const e = u[0]!;
    const s = e.subject;
    switch (e.kind) {
      case "new": return s ? `New request: ${s}` : "A new request arrived";
      case "ready": return s ? `Ready for review: ${s}` : "A quote is ready for review";
      case "escalated": return s ? `Escalated: ${s}` : "A request was escalated";
      case "approved": return s ? `Approved by a teammate: ${s}` : "A teammate approved a reply";
    }
  }
  return counts(u);
}

export interface AnnounceState { lastAt: number; pending: LiveEvent[] }
/** Whether the live region speaks now (and what), given a new batch at `now`; inside the gap the batch waits. */
export function announce(state: AnnounceState, batch: LiveEvent[], now: number): { say: string | null; state: AnnounceState } {
  const pending = [...state.pending, ...batch];
  if (pending.length === 0 || now - state.lastAt < ANNOUNCE_GAP_MS) return { say: null, state: { ...state, pending } };
  return { say: batchSummary(pending), state: { lastAt: now, pending: [] } };
}

export interface FeedEntry { key: string; kind: LiveEvent["kind"]; requestId: string; subject: string | null; at: string }
/** The bell's live entries: newest first, one per event, at most FEED_MAX. */
export function mergeFeed(feed: FeedEntry[], batch: LiveEvent[], at: string): FeedEntry[] {
  const seen = new Set(feed.map((f) => f.key));
  const fresh = unique(batch).filter((e) => !seen.has(`${e.kind}:${e.requestId}`))
    .map((e): FeedEntry => ({ key: `${e.kind}:${e.requestId}`, kind: e.kind, requestId: e.requestId, subject: e.subject, at }));
  return [...fresh.reverse(), ...feed].slice(0, FEED_MAX);
}

/** Unread = live entries after the last look + alerts whose key was not seen. */
export function unreadCount(feed: { at: string }[], seenAt: string | null, alertKeys: string[], seenAlerts: ReadonlySet<string>): number {
  const seen = seenAt === null ? -Infinity : Date.parse(seenAt);
  return feed.filter((f) => Date.parse(f.at) > seen).length + alertKeys.filter((k) => !seenAlerts.has(k)).length;
}

export function shouldNotifyDesktop(x: { optedIn: boolean; permission: "granted" | "denied" | "default" | "unsupported"; hidden: boolean }): boolean {
  return x.optedIn && x.permission === "granted" && x.hidden;
}

/** The browser notification's text: counts only, never a subject. */
export function desktopText(events: LiveEvent[]): string {
  return counts(events);
}
