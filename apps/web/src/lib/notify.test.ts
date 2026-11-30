import { describe, expect, it } from "vitest";
import {
  ANNOUNCE_GAP_MS, BATCH_MS, announce, batchSummary, desktopText, eventFromAuditInsert, eventFromRequestInsert, mergeFeed, shouldNotifyDesktop, unreadCount,
  type LiveEvent,
} from "./notify.js";

const ME = "1e450000-0000-4000-8000-0000000000c1";
const req = (id: string, subject: string | null = "Reefer to Santos") => ({ new: { id, tenant_id: "t", subject, status: "received", body: "never read" } });
const tr = (id: string, from: string, to: string, extra: Record<string, unknown> = {}) => ({
  new: { id: 1, seq: 1, request_id: id, event: "transition", actor_type: "system", actor_uid: null, created_at: "2026-11-30T10:00:00Z",
         detail: { from, to, reason: null }, est_cost_usd: 0.01, ...extra },
});

describe("live events from Realtime payloads (INSERTs only; the email's text is never read)", () => {
  it("a new request: its id and subject (untrusted text, kept as text, 160 characters)", () => {
    expect(eventFromRequestInsert(req("r1"))).toEqual({ kind: "new", requestId: "r1", subject: "Reefer to Santos" });
    expect(eventFromRequestInsert(req("r1", "x".repeat(300)))!.subject).toHaveLength(160);
    expect(eventFromRequestInsert(req("r1", null))).toEqual({ kind: "new", requestId: "r1", subject: null });
    expect(eventFromRequestInsert({ new: { subject: "no id" } })).toBeNull();
    expect(eventFromRequestInsert(null)).toBeNull();
  });
  it("a transition: drafted → ready for review, escalated (with its reason code), an approval by a teammate; nothing else", () => {
    expect(eventFromAuditInsert(tr("r1", "processing", "awaiting_review"), ME)).toEqual({ kind: "ready", requestId: "r1", subject: null });
    expect(eventFromAuditInsert(tr("r1", "processing", "escalated", { detail: { from: "processing", to: "escalated", reason: "out_of_scope_cargo" } }), ME))
      .toEqual({ kind: "escalated", requestId: "r1", subject: null, reason: "out_of_scope_cargo" });
    expect(eventFromAuditInsert(tr("r1", "awaiting_review", "sending", { actor_type: "user", actor_uid: "someone-else" }), ME)).toEqual({ kind: "approved", requestId: "r1", subject: null });
    // my own approval, a send back to review, sends, moves into processing, usage rows: no notification
    expect(eventFromAuditInsert(tr("r1", "awaiting_review", "sending", { actor_type: "user", actor_uid: ME }), ME)).toBeNull();
    expect(eventFromAuditInsert(tr("r1", "sending", "awaiting_review"), ME)).toBeNull();
    expect(eventFromAuditInsert(tr("r1", "sending", "sent"), ME)).toBeNull();
    expect(eventFromAuditInsert(tr("r1", "received", "processing"), ME)).toBeNull();
    expect(eventFromAuditInsert({ new: { ...tr("r1", "x", "y").new, event: "quote" } }, ME)).toBeNull();
    expect(eventFromAuditInsert(tr("r1", "processing", "escalated", { detail: { to: "escalated", reason: "<b>bad</b>" } }), ME)).toEqual({ kind: "escalated", requestId: "r1", subject: null, reason: null });
  });
});

describe("batching: one summary per burst, never a message per event", () => {
  const ev = (kind: LiveEvent["kind"], id: string, subject: string | null = null): LiveEvent => ({ kind, requestId: id, subject });
  it("one event reads as itself; a burst reads as counts; the same event twice counts once", () => {
    expect(batchSummary([ev("new", "r1", "Reefer to Santos")])).toBe("New request: Reefer to Santos");
    expect(batchSummary([ev("ready", "r1", null)])).toBe("A quote is ready for review");
    expect(batchSummary([ev("escalated", "r1", "Paint")])).toBe("Escalated: Paint");
    expect(batchSummary([ev("new", "r1"), ev("new", "r2"), ev("new", "r2"), ev("escalated", "r3"), ev("ready", "r4"), ev("ready", "r5")]))
      .toBe("2 new requests · 2 ready for review · 1 escalated");
    expect(batchSummary([])).toBeNull();
    expect(BATCH_MS).toBeGreaterThanOrEqual(1000);
  });
  it("the live region speaks at most once per gap: an announcement inside it waits and is merged", () => {
    let s = announce({ lastAt: -Infinity, pending: [] }, [ev("new", "r1", "A")], 0);
    expect(s.say).toBe("New request: A");
    s = announce(s.state, [ev("new", "r2", "B")], 1_000);
    expect(s.say).toBeNull();
    s = announce(s.state, [ev("escalated", "r3", "C")], 2_000);
    expect(s.say).toBeNull();
    s = announce(s.state, [], ANNOUNCE_GAP_MS + 1);
    expect(s.say).toBe("1 new request · 1 escalated");
    expect(s.state.pending).toEqual([]);
  });
  it("the bell's feed keeps the newest 30, newest first, one entry per event", () => {
    const at = (n: number) => new Date(Date.UTC(2026, 10, 30, 10, 0, n)).toISOString();
    let feed = mergeFeed([], [ev("new", "r1")], at(1));
    feed = mergeFeed(feed, [ev("new", "r1"), ev("ready", "r1")], at(2));
    expect(feed.map((f) => `${f.kind}:${f.requestId}`)).toEqual(["ready:r1", "new:r1"]);
    for (let i = 0; i < 40; i++) feed = mergeFeed(feed, [ev("new", `x${i}`)], at(10 + i));
    expect(feed).toHaveLength(30);
    expect(feed[0]!.requestId).toBe("x39");
  });
});

describe("unread, and the opt-in browser notification", () => {
  it("unread = live entries after the last look + alerts not seen", () => {
    const feed = [{ key: "a", at: "2026-11-30T10:00:02Z" }, { key: "b", at: "2026-11-30T10:00:01Z" }];
    expect(unreadCount(feed, "2026-11-30T10:00:01Z", ["s1", "s2"], new Set(["s1"]))).toBe(2);
    expect(unreadCount(feed, null, [], new Set())).toBe(2);
  });
  it("a desktop notification only when the user opted in, the browser granted it, and the tab is hidden", () => {
    expect(shouldNotifyDesktop({ optedIn: true, permission: "granted", hidden: true })).toBe(true);
    expect(shouldNotifyDesktop({ optedIn: true, permission: "granted", hidden: false })).toBe(false);
    expect(shouldNotifyDesktop({ optedIn: false, permission: "granted", hidden: true })).toBe(false);
    expect(shouldNotifyDesktop({ optedIn: true, permission: "default", hidden: true })).toBe(false);
    expect(shouldNotifyDesktop({ optedIn: true, permission: "unsupported", hidden: true })).toBe(false);
  });
  it("its text names counts, never a subject (a lock screen shows it)", () => {
    expect(desktopText([{ kind: "new", requestId: "r1", subject: "Secret customer deal" }])).toBe("1 new request");
    expect(desktopText([{ kind: "escalated", requestId: "r1", subject: "x" }, { kind: "ready", requestId: "r2", subject: "y" }])).toBe("1 ready for review · 1 escalated");
  });
});
