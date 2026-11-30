/**
 * Alerts (dashboard Stage 5, migration 0045 dashboard_alerts): what needs someone's attention, computed by the database
 * for the caller's company — rate snapshots whose last valid day is at most the owner's N days away (company setting
 * alert_snapshot_days, default 14) and escalations waiting at least the owner's hours (alert_escalation_hours, default 4).
 * The database selects; this file parses the payload by an allowlist and says it in words, counting days the way the
 * database does — the company's calendar days in its time zone (daysLeft; one case table with the proof). Stale FX and
 * fuel alerts come when those sources exist (P3a-2/3): none is shown before then.
 */
import { reasonLabel } from "./format";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface SnapshotAlert { id: string; import_id: string; tariff_id: string; version: string; modes: string[]; valid_to: string }
export interface EscalationAlert { id: string; subject: string | null; reason: string | null; escalated_at: string }
export interface Alerts {
  as_of: string;
  tz: string;
  today: string;
  settings: { snapshot_days: number; escalation_hours: number };
  snapshots: { total: number; items: SnapshotAlert[] };
  escalations: { total: number; items: EscalationAlert[] };
}

/** The calendar day of an instant in a zone ("2026-12-01"), or null when either is unreadable. */
function localDay(at: string, zone: string): string | null {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return null;
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}`;
  } catch {
    return null;
  }
}

/** Days from today (the company's, at `asOf`) to a snapshot's last valid day: 0 today, −1 yesterday — the database's
 *  `valid_to − (as_of at time zone tz)::date`. Null when a date or the zone is unreadable. */
export function daysLeft(validTo: string, asOf: string, zone: string): number | null {
  const today = localDay(asOf, zone);
  if (!today || !DAY.test(validTo)) return null;
  const a = Date.parse(`${validTo}T00:00:00Z`);
  const b = Date.parse(`${today}T00:00:00Z`);
  return Number.isNaN(a) ? null : Math.round((a - b) / 86_400_000);
}

/** A snapshot's last valid day in words (valid_to is inclusive: the matcher prices on it). */
export function snapshotWhen(days: number | null): string {
  if (days === null) return "Last valid day unknown";
  if (days < 0) return `Ended ${days === -1 ? "yesterday" : `${-days} days ago`} — still the active rate`;
  if (days === 0) return "Last valid day is today";
  if (days === 1) return "Last valid day is tomorrow";
  return `Last valid day in ${days} days`;
}

/** An escalation has waited at least `hours` (inclusive, as the database selects). */
export function overThreshold(escalatedAt: string, asOf: string, hours: number): boolean {
  return Date.parse(asOf) - Date.parse(escalatedAt) >= hours * 3_600_000;
}

/** How long an escalation has waited: "waiting 20 min", "waiting 5 h", from two days "waiting 2 d 3 h". */
export function escalationWait(escalatedAt: string, asOf: string): string {
  const min = Math.max(0, Math.floor((Date.parse(asOf) - Date.parse(escalatedAt)) / 60_000));
  if (min < 60) return `waiting ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `waiting ${h} h`;
  return `waiting ${Math.floor(h / 24)} d ${h % 24} h`;
}

// ── the payload ───────────────────────────────────────────────────────────────────────────────────────────────────────
const obj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const count = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x) && x >= 0;
const isTime = (x: unknown): x is string => typeof x === "string" && !Number.isNaN(Date.parse(x));

function snapshot(x: unknown): SnapshotAlert | null {
  if (!obj(x)) return null;
  const { id, import_id, tariff_id, version, modes, valid_to } = x;
  if (typeof id !== "string" || !UUID.test(id) || typeof import_id !== "string" || !UUID.test(import_id)) return null;
  if (typeof tariff_id !== "string" || typeof version !== "string" || typeof valid_to !== "string" || !DAY.test(valid_to)) return null;
  if (!Array.isArray(modes) || !modes.every((m) => typeof m === "string")) return null;
  return { id, import_id, tariff_id: tariff_id.slice(0, 80), version: version.slice(0, 60), modes: modes as string[], valid_to };
}
function escalation(x: unknown): EscalationAlert | null {
  if (!obj(x)) return null;
  const { id, subject, reason, escalated_at } = x;
  if (typeof id !== "string" || !UUID.test(id) || !isTime(escalated_at)) return null;
  return {
    id,
    subject: typeof subject === "string" ? subject.slice(0, 160) : null,
    reason: typeof reason === "string" && /^[a-z][a-z0-9_]{0,59}$/.test(reason) ? reason : null,
    escalated_at,
  };
}

/** dashboard_alerts' payload by its allowlist; null when it is not one (a malformed item is dropped, not the payload). */
export function parseAlerts(x: unknown): Alerts | null {
  if (!obj(x) || !isTime(x.as_of) || typeof x.tz !== "string" || typeof x.today !== "string" || !DAY.test(x.today)) return null;
  if (!obj(x.settings) || !count(x.settings.snapshot_days) || !count(x.settings.escalation_hours)) return null;
  if (!obj(x.snapshots) || !count(x.snapshots.total) || !Array.isArray(x.snapshots.items)) return null;
  if (!obj(x.escalations) || !count(x.escalations.total) || !Array.isArray(x.escalations.items)) return null;
  return {
    as_of: x.as_of, tz: x.tz, today: x.today,
    settings: { snapshot_days: x.settings.snapshot_days, escalation_hours: x.settings.escalation_hours },
    snapshots: { total: x.snapshots.total, items: x.snapshots.items.map(snapshot).filter((s): s is SnapshotAlert => s !== null) },
    escalations: { total: x.escalations.total, items: x.escalations.items.map(escalation).filter((e): e is EscalationAlert => e !== null) },
  };
}

export interface AlertsReader {
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}
export async function readAlerts(client: AlertsReader): Promise<Alerts> {
  const { data, error } = await client.rpc("dashboard_alerts", {});
  if (error) throw error;
  const a = parseAlerts(data);
  if (!a) throw new Error("dashboard_alerts: the payload is not alerts");
  return a;
}

// ── one list for the bell and the Overview ────────────────────────────────────────────────────────────────────────────
export interface AlertItem {
  /** Stable while the fact holds: a snapshot renewed (another last day) or a new escalation is a new alert. */
  key: string;
  tone: "danger" | "warn";
  title: string;
  detail: string;
  href: string;
}

export function alertItems(a: Alerts): AlertItem[] {
  return [
    ...a.snapshots.items.map((s): AlertItem => {
      const d = daysLeft(s.valid_to, a.as_of, a.tz);
      return {
        key: `snapshot:${s.id}:${s.valid_to}`,
        tone: d !== null && d < 0 ? "danger" : "warn",
        title: `Rate ${s.tariff_id} · ${s.version}`,
        detail: snapshotWhen(d),
        href: "/rates/snapshots",
      };
    }),
    ...a.escalations.items.map((e): AlertItem => ({
      key: `escalation:${e.id}:${e.escalated_at}`,
      tone: "warn",
      title: e.subject ?? "(no subject)",
      detail: `Escalated · ${escalationWait(e.escalated_at, a.as_of)} · ${e.reason === null ? "No reason recorded" : reasonLabel(e.reason)}`,
      href: `/inbox?f=escalated&sel=${e.id}`,
    })),
  ];
}

/** How many alerts there are in all (the lists carry the first 20 / 6). */
export const alertTotal = (a: Alerts) => a.snapshots.total + a.escalations.total;
