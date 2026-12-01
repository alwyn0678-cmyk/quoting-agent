/**
 * Activity (dashboard Stage 5, migration 0045 activity_feed): the company's timeline of who did what, from its audit log —
 * approvals, sends, re-runs, drafts and escalations, archives, rate imports, settings versions, role changes, invitations
 * and removals. The database chooses the rows (never a run's usage row: no model, tokens, cost or extraction), allowlists
 * each row's detail (no hash, no body; an invitee's address for owners only) and pages them by (time, seq). This file
 * keeps the kinds equal to the database's (a test reads 0045), labels every one, parses the payload by an allowlist and
 * keeps the page's filters in the URL — allowlisted too.
 */
import { reasonLabel } from "./format";
import { ROLE_LABEL, ROLES, type Role } from "./roles";
import { SETTING_LABEL, SETTINGS_KEYS } from "./settings";

/** activity_kinds() of 0045, in its order. */
export const ACTIVITY_KINDS = [
  "approved", "send_returned", "sent", "rerun", "drafted", "escalated", "run_error", "archived", "unarchived",
  "rate_import_activated", "rate_import_rejected", "settings_updated", "role_changed", "member_invited",
  "invitation_resent", "invitation_revoked", "invitation_accepted", "member_removed", "member_restored",
] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

/** Each kind's name in the type filter. */
export const KIND_LABEL: Record<ActivityKind, string> = {
  approved: "Approvals", send_returned: "Sends returned for review", sent: "Replies sent", rerun: "Re-runs", drafted: "Quotes drafted",
  escalated: "Escalations", run_error: "Run errors", archived: "Archived", unarchived: "Restored from the archive",
  rate_import_activated: "Rate imports activated", rate_import_rejected: "Rate imports rejected", settings_updated: "Settings versions",
  role_changed: "Role changes", member_invited: "Invitations sent", invitation_resent: "Invitations resent", invitation_revoked: "Invitations revoked",
  invitation_accepted: "Invitations accepted", member_removed: "Members removed", member_restored: "Members restored",
};

/** The type filter's groups: every kind in exactly one. */
export const ACTIVITY_GROUPS: readonly { label: string; kinds: readonly ActivityKind[] }[] = [
  { label: "Quotes", kinds: ["approved", "sent", "send_returned", "drafted", "escalated", "rerun", "run_error", "archived", "unarchived"] },
  { label: "Rates", kinds: ["rate_import_activated", "rate_import_rejected"] },
  { label: "Team", kinds: ["role_changed", "member_invited", "invitation_resent", "invitation_revoked", "invitation_accepted", "member_removed", "member_restored"] },
  { label: "Settings", kinds: ["settings_updated"] },
];

export interface ActivityActor { type: "user" | "system"; id: string | null; email: string | null }
export interface ActivityItem {
  seq: number;
  at: string;
  kind: ActivityKind;
  actor: ActivityActor;
  /** The request it concerns (its subject — the email's, untrusted text — and whether it is archived), or null. */
  request: { id: string; subject: string | null; archived: boolean } | null;
  detail: Record<string, unknown>;
}
export interface Cursor { at: string; seq: number }
export interface Feed { tz: string; items: ActivityItem[]; next: Cursor | null }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const obj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isKind = (x: unknown): x is ActivityKind => typeof x === "string" && (ACTIVITY_KINDS as readonly string[]).includes(x);
const isRole = (x: unknown): x is Role => typeof x === "string" && (ROLES as readonly string[]).includes(x);
const isTime = (x: unknown): x is string => typeof x === "string" && /^\d{4}-\d{2}-\d{2}T/.test(x) && !Number.isNaN(Date.parse(x));
const isSeq = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x > 0;
const strOrNull = (x: unknown, max: number): string | null => (typeof x === "string" ? x.slice(0, max) : null);
const memberOf = (x: unknown) => (obj(x) && typeof x.id === "string" && UUID.test(x.id) ? { id: x.id, email: strOrNull(x.email, 320) } : null);

/** Each kind's detail, by its allowlist (the database's; a key it does not list never reaches the page). */
function detailOf(kind: ActivityKind, d: Record<string, unknown>): Record<string, unknown> {
  const uuid = (x: unknown) => (typeof x === "string" && UUID.test(x) ? x : null);
  switch (kind) {
    case "rerun":
      return { from: d.from === "escalated" || d.from === "error" ? d.from : null };
    case "escalated":
      return { reason: typeof d.reason === "string" && /^[a-z][a-z0-9_]{0,59}$/.test(d.reason) ? d.reason : null };
    case "rate_import_activated":
      return { import_id: uuid(d.import_id), mapping_id: strOrNull(d.mapping_id, 120), snapshots: typeof d.snapshots === "number" ? d.snapshots : null };
    case "rate_import_rejected":
      return { import_id: uuid(d.import_id), mapping_id: strOrNull(d.mapping_id, 120), reason: strOrNull(d.reason, 200) };
    case "settings_updated":
      return {
        version_from: typeof d.version_from === "number" ? d.version_from : null,
        version_to: typeof d.version_to === "number" ? d.version_to : null,
        changed: Array.isArray(d.changed) ? d.changed.filter((k): k is string => typeof k === "string" && (SETTINGS_KEYS as readonly string[]).includes(k)) : [],
      };
    case "role_changed":
      return { member: memberOf(d.member), from: isRole(d.from) ? d.from : null, to: isRole(d.to) ? d.to : null };
    case "member_removed":
    case "member_restored":
      return { member: memberOf(d.member) };
    case "member_invited":
    case "invitation_resent":
    case "invitation_revoked":
    case "invitation_accepted":
      return { invitation_id: uuid(d.invitation_id), role: isRole(d.role) ? d.role : null, email: strOrNull(d.email, 254) };
    default:
      return {};
  }
}

function item(x: unknown): ActivityItem | null {
  if (!obj(x) || !isSeq(x.seq) || !isTime(x.at) || !isKind(x.kind) || !obj(x.actor)) return null;
  const a = x.actor;
  if (a.type !== "user" && a.type !== "system") return null;
  const actor: ActivityActor = { type: a.type, id: typeof a.id === "string" && UUID.test(a.id) ? a.id : null, email: strOrNull(a.email, 320) };
  let request: ActivityItem["request"] = null;
  if (obj(x.request)) {
    if (typeof x.request.id !== "string" || !UUID.test(x.request.id)) return null;
    request = { id: x.request.id, subject: strOrNull(x.request.subject, 160), archived: x.request.archived === true };
  }
  return { seq: x.seq, at: x.at, kind: x.kind, actor, request, detail: detailOf(x.kind, obj(x.detail) ? x.detail : {}) };
}

/** activity_feed's payload by its allowlist; null when it is not one (a malformed row is dropped, not the page). */
export function parseFeed(x: unknown): Feed | null {
  if (!obj(x) || typeof x.tz !== "string" || !Array.isArray(x.items)) return null;
  const next = obj(x.next) && isTime(x.next.at) && isSeq(x.next.seq) ? { at: x.next.at, seq: x.next.seq } : null;
  return { tz: x.tz, items: x.items.map(item).filter((i): i is ActivityItem => i !== null), next };
}

// ── one sentence per row ──────────────────────────────────────────────────────────────────────────────────────────────
const who = (a: ActivityActor) => (a.type === "system" ? "QuoteAgent" : (a.email ?? "A former member"));
const subjectOf = (i: ActivityItem) => (i.request === null ? "a request" : i.request.subject ? `“${i.request.subject}”` : "a request (no subject)");
const role = (r: unknown) => (isRole(r) ? ROLE_LABEL[r] : "an unknown role");
const memberName = (m: unknown, fallback: string) => (obj(m) && typeof m.email === "string" ? m.email : fallback);

export function activitySentence(i: ActivityItem): string {
  const d = i.detail;
  const by = who(i.actor);
  switch (i.kind) {
    case "approved": return `${by} approved the reply to ${subjectOf(i)}`;
    case "send_returned": return `The send of ${subjectOf(i)} failed before sending — it is back for review`;
    case "sent": return `QuoteAgent sent the reply to ${subjectOf(i)}`;
    case "rerun": return `${by} re-ran ${subjectOf(i)}${d.from ? ` (it was ${d.from === "error" ? "a run error" : "escalated"})` : ""}`;
    case "drafted": return `QuoteAgent drafted a quote for ${subjectOf(i)}`;
    case "escalated": return `QuoteAgent escalated ${subjectOf(i)}${typeof d.reason === "string" ? `: ${reasonLabel(d.reason)}` : ""}`;
    case "run_error": return `The run for ${subjectOf(i)} stopped with an error`;
    case "archived": return `${by} archived ${subjectOf(i)}`;
    case "unarchived": return `${by} restored ${subjectOf(i)} from the archive`;
    case "rate_import_activated": {
      const parts = [typeof d.mapping_id === "string" ? d.mapping_id : null, typeof d.snapshots === "number" ? `${d.snapshots} tariff${d.snapshots === 1 ? "" : "s"}` : null].filter(Boolean);
      return `${by} activated a rate import${parts.length ? ` (${parts.join(", ")})` : ""}`;
    }
    case "rate_import_rejected":
      return `${by} rejected a rate import${typeof d.mapping_id === "string" ? ` (${d.mapping_id})` : ""}${typeof d.reason === "string" ? `: “${d.reason}”` : ""}`;
    case "settings_updated": {
      const changed = Array.isArray(d.changed) ? (d.changed as (typeof SETTINGS_KEYS)[number][]).map((k) => SETTING_LABEL[k]) : [];
      return `${by} saved settings${typeof d.version_to === "number" ? ` version ${d.version_to}` : ""}${changed.length ? `: ${changed.join(", ")}` : ""}`;
    }
    case "role_changed": return `${by} changed ${memberName(d.member, "a former member")} from ${role(d.from)} to ${role(d.to)}`;
    case "member_invited": return `${by} invited ${typeof d.email === "string" ? d.email : "a teammate"} as ${role(d.role)}`;
    case "invitation_resent": return typeof d.email === "string" ? `${by} resent the invitation to ${d.email}` : `${by} resent an invitation (${role(d.role)})`;
    case "invitation_revoked": return typeof d.email === "string" ? `${by} revoked the invitation of ${d.email}` : `${by} revoked an invitation (${role(d.role)})`;
    case "invitation_accepted": return `${by} accepted the invitation and joined as ${role(d.role)}`;
    case "member_removed": return `${by} removed ${memberName(d.member, "a former member")} from the team`;
    case "member_restored": return `${by} restored ${memberName(d.member, "a former member")} to the team`;
  }
}

// ── the page's filters in the URL ─────────────────────────────────────────────────────────────────────────────────────
export interface ActivityQuery {
  kinds: ActivityKind[];
  /** A member's id, "system" (QuoteAgent), or null (everyone). */
  person: string | null;
  from: string | null;
  to: string | null;
  before: Cursor | null;
}

const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** The page's query, every value allowlisted (an unknown kind, person, day or cursor is dropped). */
export function parseActivityQuery(p: Record<string, string | string[] | undefined>): ActivityQuery {
  const kinds = (Array.isArray(p.kind) ? p.kind : p.kind ? [p.kind] : []).filter(isKind);
  const person = first(p.person)?.toLowerCase() ?? null;
  const from = first(p.from) ?? null;
  const to = first(p.to) ?? null;
  const okFrom = from !== null && DAY.test(from) ? from : null;
  const okTo = to !== null && DAY.test(to) && (okFrom === null || to >= okFrom) ? to : null;
  const m = /^(.+)~(\d{1,15})$/.exec(first(p.before) ?? "");
  const before = m && isTime(m[1]) ? { at: m[1]!, seq: Number(m[2]) } : null;
  return {
    kinds: [...new Set(kinds)],
    person: person === "system" || (person !== null && UUID.test(person)) ? person : null,
    from: okFrom,
    to: okTo,
    before,
  };
}

export function activityHref(q: ActivityQuery): string {
  const s = new URLSearchParams();
  for (const k of q.kinds) s.append("kind", k);
  if (q.person) s.set("person", q.person);
  if (q.from) s.set("from", q.from);
  if (q.to) s.set("to", q.to);
  if (q.before) s.set("before", `${q.before.at}~${q.before.seq}`);
  const qs = s.toString();
  return qs ? `/activity?${qs}` : "/activity";
}

export const ACTIVITY_PAGE = 50;

export interface FeedReader {
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}
export async function readFeed(client: FeedReader, q: ActivityQuery): Promise<Feed> {
  const { data, error } = await client.rpc("activity_feed", {
    p_kinds: q.kinds.length ? q.kinds : null, p_actor: q.person, p_from: q.from, p_to: q.to,
    p_before_at: q.before?.at ?? null, p_before_seq: q.before?.seq ?? null, p_limit: ACTIVITY_PAGE,
  });
  if (error) throw error;
  const f = parseFeed(data);
  if (!f) throw new Error("activity_feed: the payload is not a feed");
  return f;
}
