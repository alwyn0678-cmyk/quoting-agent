import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ACTIVITY_GROUPS, ACTIVITY_KINDS, KIND_LABEL, activityHref, activitySentence, parseActivityQuery, parseFeed, type ActivityItem, type ActivityKind,
} from "./activity.js";

const MIGRATION_0045 = readFileSync(join(__dirname, "../../../../supabase/migrations/0045_team_alerts_activity.sql"), "utf8");

describe("activity kinds — the database's list, every one labelled", () => {
  it("ACTIVITY_KINDS is activity_kinds() of 0045, in order", () => {
    const body = /function public\.activity_kinds\(\)[\s\S]*?select array\[([\s\S]*?)\]/.exec(MIGRATION_0045)![1]!;
    expect([...ACTIVITY_KINDS]).toEqual([...body.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!));
  });
  it("every kind has a label and sits in exactly one filter group", () => {
    for (const k of ACTIVITY_KINDS) expect(KIND_LABEL[k], k).toMatch(/^[A-Z][a-z]/);
    const grouped = ACTIVITY_GROUPS.flatMap((g) => g.kinds);
    expect([...grouped].sort()).toEqual([...ACTIVITY_KINDS].sort());
    expect(new Set(grouped).size).toBe(grouped.length);
  });
});

const base = (kind: ActivityKind, over: Partial<ActivityItem> = {}): ActivityItem => ({
  seq: 10, at: "2026-11-29T12:00:00.123456+00:00", kind,
  actor: { type: "user", id: "1e450000-0000-4000-8000-0000000000c1", email: "owner@example.test" },
  request: null, detail: {}, ...over,
});
const REQ = { id: "0c450000-0000-4000-8000-0000000000f1", subject: "Reefer to Santos", archived: false };
const ITEMS: Record<ActivityKind, [ActivityItem, string]> = {
  approved: [base("approved", { request: REQ }), "owner@example.test approved the reply to “Reefer to Santos”"],
  send_returned: [base("send_returned", { actor: { type: "system", id: null, email: null }, request: REQ }), "The send of “Reefer to Santos” failed before sending — it is back for review"],
  sent: [base("sent", { actor: { type: "system", id: null, email: null }, request: REQ }), "QuoteAgent sent the reply to “Reefer to Santos”"],
  rerun: [base("rerun", { request: REQ, detail: { from: "escalated" } }), "owner@example.test re-ran “Reefer to Santos” (it was escalated)"],
  drafted: [base("drafted", { actor: { type: "system", id: null, email: null }, request: REQ }), "QuoteAgent drafted a quote for “Reefer to Santos”"],
  escalated: [base("escalated", { actor: { type: "system", id: null, email: null }, request: REQ, detail: { reason: "out_of_scope_cargo" } }), "QuoteAgent escalated “Reefer to Santos”: Cargo type not handled"],
  run_error: [base("run_error", { actor: { type: "system", id: null, email: null }, request: REQ }), "The run for “Reefer to Santos” stopped with an error"],
  archived: [base("archived", { request: REQ }), "owner@example.test archived “Reefer to Santos”"],
  unarchived: [base("unarchived", { request: REQ }), "owner@example.test restored “Reefer to Santos” from the archive"],
  rate_import_activated: [base("rate_import_activated", { detail: { import_id: "a1450000-0000-4000-8000-0000000000c1", mapping_id: "linkport/fcl", snapshots: 2 } }), "owner@example.test activated a rate import (linkport/fcl, 2 tariffs)"],
  rate_import_rejected: [base("rate_import_rejected", { detail: { import_id: "a1450000-0000-4000-8000-0000000000c1", mapping_id: "linkport/fcl", reason: "Wrong quarter" } }), "owner@example.test rejected a rate import (linkport/fcl): “Wrong quarter”"],
  settings_updated: [base("settings_updated", { detail: { version_from: 3, version_to: 4, changed: ["time_zone", "alert_snapshot_days"] } }), "owner@example.test saved settings version 4: Time zone, Rate alert window"],
  role_changed: [base("role_changed", { detail: { member: { id: "1e450000-0000-4000-8000-0000000000c2", email: "reviewer@example.test" }, from: "viewer", to: "reviewer" } }), "owner@example.test changed reviewer@example.test from Viewer to Reviewer"],
  member_invited: [base("member_invited", { detail: { invitation_id: "5e450000-0000-4000-8000-0000000000f1", role: "viewer", email: "new@example.test" } }), "owner@example.test invited new@example.test as Viewer"],
  invitation_resent: [base("invitation_resent", { detail: { invitation_id: "5e450000-0000-4000-8000-0000000000f1", role: "viewer", email: null } }), "owner@example.test resent an invitation (Viewer)"],
  invitation_revoked: [base("invitation_revoked", { detail: { invitation_id: "5e450000-0000-4000-8000-0000000000f1", role: "viewer", email: "new@example.test" } }), "owner@example.test revoked the invitation of new@example.test"],
  invitation_accepted: [base("invitation_accepted", { actor: { type: "user", id: "1e450000-0000-4000-8000-0000000000c3", email: "new@example.test" }, detail: { invitation_id: "5e450000-0000-4000-8000-0000000000f1", role: "viewer", email: "new@example.test" } }), "new@example.test accepted the invitation and joined as Viewer"],
  member_removed: [base("member_removed", { detail: { member: { id: "1e450000-0000-4000-8000-0000000000c3", email: "viewer@example.test" } } }), "owner@example.test removed viewer@example.test from the team"],
  member_restored: [base("member_restored", { actor: { type: "system", id: null, email: null }, detail: { member: { id: "1e450000-0000-4000-8000-0000000000c3", email: null } } }), "QuoteAgent restored a former member to the team"],
};

describe("what each kind says (one sentence, from allowlisted fields only)", () => {
  it.each(ACTIVITY_KINDS.map((k) => [k]))("%s", (k) => {
    const [item, sentence] = ITEMS[k as ActivityKind];
    expect(activitySentence(item)).toBe(sentence);
  });
  it("a request whose subject is gone, or none at all, still reads as a sentence", () => {
    expect(activitySentence(base("approved", { request: { id: REQ.id, subject: null, archived: true } }))).toBe("owner@example.test approved the reply to a request (no subject)");
    expect(activitySentence(base("escalated", { actor: { type: "system", id: null, email: null }, request: REQ, detail: { reason: null } }))).toBe("QuoteAgent escalated “Reefer to Santos”");
  });
});

describe("activity_feed's payload — allowlisted, fail closed", () => {
  it("keeps the known keys; an unknown kind, a bad seq or a bad time drops that row only", () => {
    const raw = {
      tz: "Europe/Amsterdam",
      next: { at: "2026-11-29T12:00:00.123456+00:00", seq: 10 },
      items: [
        { ...ITEMS.approved[0], extra: "x", actor: { ...ITEMS.approved[0].actor, uid: "x" } },
        { ...ITEMS.sent[0], kind: "quote" },
        { ...ITEMS.sent[0], seq: "ten" },
        { ...ITEMS.sent[0], at: "yesterday" },
        { ...ITEMS.rate_import_activated[0], detail: { import_id: "a1450000-0000-4000-8000-0000000000c1", mapping_id: "linkport/fcl", snapshots: 2, diff_hash: "x" } },
      ],
    };
    const f = parseFeed(raw)!;
    expect(f.items.map((i) => i.kind)).toEqual(["approved", "rate_import_activated"]);
    expect(Object.keys(f.items[0]!).sort()).toEqual(["actor", "at", "detail", "kind", "request", "seq"]);
    expect(Object.keys(f.items[0]!.actor).sort()).toEqual(["email", "id", "type"]);
    expect(Object.keys(f.items[1]!.detail).sort()).toEqual(["import_id", "mapping_id", "snapshots"]);
    expect(f.next).toEqual({ at: "2026-11-29T12:00:00.123456+00:00", seq: 10 });
    expect(parseFeed({ tz: "UTC", items: "x", next: null })).toBeNull();
  });
});

describe("the page's filters in the URL — allowlisted", () => {
  it("kinds, a person (a member id or the system), local days and the cursor; anything else is dropped", () => {
    const q = parseActivityQuery({
      kind: ["approved", "quote", "sent"], person: "1E450000-0000-4000-8000-0000000000C1", from: "2026-11-01", to: "2026-11-30",
      before: "2026-11-29T12:00:00.123456+00:00~10",
    });
    expect(q).toEqual({ kinds: ["approved", "sent"], person: "1e450000-0000-4000-8000-0000000000c1", from: "2026-11-01", to: "2026-11-30",
                        before: { at: "2026-11-29T12:00:00.123456+00:00", seq: 10 } });
    expect(parseActivityQuery({ person: "system" }).person).toBe("system");
    expect(parseActivityQuery({ person: "everyone", from: "2026-13-01", to: "yesterday", before: "x~y" })).toEqual({ kinds: [], person: null, from: null, to: null, before: null });
    expect(parseActivityQuery({ from: "2026-11-30", to: "2026-11-01" })).toMatchObject({ from: "2026-11-30", to: null });
  });
  it("activityHref round-trips the filters, the cursor included", () => {
    const q = { kinds: ["approved" as const], person: "system" as const, from: "2026-11-01", to: null, before: { at: "2026-11-29T12:00:00+00:00", seq: 7 } };
    const href = activityHref(q);
    expect(href).toBe("/activity?kind=approved&person=system&from=2026-11-01&before=2026-11-29T12%3A00%3A00%2B00%3A00%7E7");
    const params = Object.fromEntries([...new URL(href, "http://x").searchParams.entries()].map(([k, v]) => [k, v]));
    expect(parseActivityQuery(params)).toEqual(q);
    expect(activityHref({ kinds: [], person: null, from: null, to: null, before: null })).toBe("/activity");
  });
});
