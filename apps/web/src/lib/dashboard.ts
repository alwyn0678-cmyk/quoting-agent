/**
 * Dashboard data access (1C.3). Reads the caller's quote_requests with their quote + draft. Tenant
 * scoping is enforced by Supabase RLS on the caller's JWT (browser anon + session), NOT by a filter
 * here — that is exactly what AC-5 proves. The rendered quote breakdown is read from the immutable
 * `breakdown_snapshot`, so the view is consistent with AC-4 (never the live card). Two snapshot shapes
 * coexist in `quotes` (migration 0021): v1 = the legacy RateQuote, v2 = the sell-only QuoteViewV2.
 * `quote_internals` (costs, margins) is service_role-only and is never read here.
 */

import { eur, minorMoney } from "./format";
import type { ListFilter } from "./review";

/**
 * The fields the dashboard renders from a v1 quote's immutable `breakdown_snapshot` (the priced
 * RateQuote frozen at pricing time). Declared LOCALLY so apps/web carries NO cross-package type
 * dependency (extends the D-19 decoupling) — which also lets the dashboard build standalone with
 * Vercel's root directory = apps/web. A full RateQuote satisfies this structurally.
 */
interface QuoteSnapshotV1 {
  lane: string;
  rate_card_version: string;
  container_type: string;
  container_qty: number;
  base_per_container: number;
  surcharges: { code: string; amount_per_container: number }[];
  per_shipment_fees: { code: string; amount: number }[];
  all_in_total: number;
  validity_through: string;
}

/** Summary every quote view carries, whatever its version — what lists and outcome links render. */
interface QuoteSummaryBase {
  /** One-line description, e.g. "NLRTM-USNYC · 2×40HC" (v1) or "<route> · FCL · 2 options" (v2). */
  headline: string;
  /** Display total with currency, exact from minor units (v2: the first/lowest option); null if unreadable. */
  total: string | null;
  /** Validity of the summarised (first, lowest-total) option; null if unreadable. */
  validity: string | null;
  option_count: number;
}

export type QuoteV1View = QuoteSummaryBase & { version: 1 } & QuoteSnapshotV1;

/** One presented v2 option, amounts pre-formatted for display (sell only — no costs exist here). */
export interface QuoteOptionView {
  option_id: string;
  carrier_label: string | null;
  mode: string;
  route: string;
  transit_days: number | null;
  valid_until: string;
  /** The email's lines under the option heading (its own cargo line, "Rated at … kg"); [] on older rows. */
  notes: string[];
  /** Per-line amounts; empty for a cost-based option shown as total-only (no buy prices revealed). */
  lines: { code: string; label: string; quantity: string; sell: string }[];
  /** Names of the charges an option includes (always present; the only detail when not itemised). */
  included: string[];
  total: string;
  /** The same total exactly, in minor units with its currency — compared (never as floats) for Lowest/Fastest. */
  total_minor: string;
  currency: string;
  /** Whether the customer email lists per-line amounts for this option (false: total only — absent on older rows). */
  itemized: boolean;
  fx_notes: { from: string; to: string; source: string; as_of: string }[];
}
/** `cargo`: the email's cargo summary; null on rows stored before it was part of the snapshot. */
export type QuoteV2View = QuoteSummaryBase & { version: 2; currency: string; cargo: string | null; options: QuoteOptionView[]; assumptions: string[] };

/** A quote row exists but its snapshot matches neither shape — render a safe notice, never crash. */
export type QuoteUnreadableView = QuoteSummaryBase & { version: "unreadable" };

export type QuoteView = QuoteV1View | QuoteV2View | QuoteUnreadableView;

export interface RequestView {
  id: string;
  status: string;
  from_email: string | null;
  subject: string | null;
  body: string | null;
  created_at: string;
  archived_at: string | null;
  escalation_reason: string | null;
  /** outcome_detail.missing_fields (v2 runs); [] for older rows or when absent. */
  missing_fields: string[];
  injection_flag: boolean;
  /** The address the send worker will mail — the database's public.send_to (the LAST <...> group, never
   *  the sender-controlled display name; the same value the approval binds and claim_for_send hands
   *  the worker); null when there is none, so the reply cannot be sent or approved. */
  send_to: string | null;
  /** public.approval_fingerprint of exactly this view (recipient, reply, quote) — posted back with an
   *  approval so the database refuses it if anything changed since the render (review R2 #5). */
  approval_fingerprint: string | null;
  quote: QuoteView | null;
  // sent_at = a REAL Graph send happened (D-27); simulated_sent_at = the legacy simulated stamp.
  // send_body = exactly what claim_for_send hands the worker: coalesce(edited_body, body).
  draft: { subject: string; body: string; send_body: string; simulated_sent_at: string | null; sent_at: string | null } | null;
  /** The run's stored extraction (quote_requests.extraction — untrusted model output, read as data): selected only
   *  for the one request on screen ({ detail: true }); null in lists and when none is stored. */
  extraction: unknown;
}

/** A joined row as returned by the embedded select below (PostgREST embeds 1:1 relations as arrays). */
type RawDraft = {
  subject: string;
  body: string;
  edited_body?: string | null;
  simulated_sent_at: string | null;
  sent_at?: string | null;
};
export interface RawRequestRow {
  id: string;
  status: string;
  from_email: string | null;
  subject: string | null;
  body?: string | null;
  created_at: string;
  archived_at?: string | null;
  escalation_reason: string | null;
  outcome_detail?: unknown;
  injection_flag: boolean;
  /** Computed columns (migration 0031), selected with the row. */
  send_to?: string | null;
  approval_fingerprint?: string | null;
  quotes: RawQuote[] | RawQuote | null;
  drafts: RawDraft[] | RawDraft | null;
  extraction?: unknown;
}

/** quote_version is absent on pre-0021 fixtures/rows; the snapshot is untrusted jsonb until parsed. */
type RawQuote = { quote_version?: number | null; breakdown_snapshot: unknown };

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isStr = (x: unknown): x is string => typeof x === "string";
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

function parseV1(x: unknown): QuoteV1View | null {
  if (!isObj(x)) return null;
  const { lane, rate_card_version, container_type, container_qty, base_per_container, surcharges, per_shipment_fees, all_in_total, validity_through } = x;
  if (!isStr(lane) || !isStr(rate_card_version) || !isStr(container_type) || !isStr(validity_through)) return null;
  if (!isNum(container_qty) || !isNum(base_per_container) || !isNum(all_in_total)) return null;
  if (!Array.isArray(surcharges) || !surcharges.every((c) => isObj(c) && isStr(c.code) && isNum(c.amount_per_container))) return null;
  if (!Array.isArray(per_shipment_fees) || !per_shipment_fees.every((f) => isObj(f) && isStr(f.code) && isNum(f.amount))) return null;
  return {
    version: 1,
    headline: `${lane} · ${container_qty}×${container_type}`,
    total: eur(all_in_total),
    validity: validity_through,
    option_count: 1,
    lane,
    container_type,
    container_qty,
    base_per_container,
    surcharges: surcharges as QuoteSnapshotV1["surcharges"],
    per_shipment_fees: per_shipment_fees as QuoteSnapshotV1["per_shipment_fees"],
    all_in_total,
    validity_through,
    rate_card_version,
  };
}

/** A wire amount { minor, currency } formatted exactly, or null if malformed. */
function wireMoney(m: unknown): string | null {
  return isObj(m) && isStr(m.minor) && isStr(m.currency) ? minorMoney(m.minor, m.currency) : null;
}

function parseOptionV2(o: unknown): QuoteOptionView | null {
  if (!isObj(o)) return null;
  const { option_id, carrier_label, mode, route, transit_days, valid_until, lines, fx_notes } = o;
  const included = o.included ?? [];
  if (!Array.isArray(included) || !included.every(isStr)) return null;
  const notes = o.notes ?? [];
  if (!Array.isArray(notes) || !notes.every(isStr)) return null;
  if (!isStr(option_id) || !isStr(mode) || !isStr(route) || !isStr(valid_until)) return null;
  if (carrier_label !== null && !isStr(carrier_label)) return null;
  if (transit_days !== null && !isNum(transit_days)) return null;
  const total = wireMoney(o.total);
  if (total === null || !Array.isArray(lines) || !Array.isArray(fx_notes)) return null;
  const lineViews: QuoteOptionView["lines"] = [];
  for (const l of lines) {
    const sell = isObj(l) ? wireMoney(l.sell) : null;
    if (!isObj(l) || sell === null || !isStr(l.code) || !isStr(l.label) || !isStr(l.quantity)) return null;
    lineViews.push({ code: l.code, label: l.label, quantity: l.quantity, sell });
  }
  if (!fx_notes.every((n) => isObj(n) && isStr(n.from) && isStr(n.to) && isStr(n.source) && isStr(n.as_of))) return null;
  const wire = o.total as { minor: string; currency: string }; // checked by wireMoney above
  return {
    option_id,
    carrier_label,
    mode,
    route,
    transit_days,
    valid_until,
    notes: notes as string[],
    lines: lineViews,
    included: included as string[],
    total,
    total_minor: wire.minor,
    currency: wire.currency,
    itemized: typeof o.itemized === "boolean" ? o.itemized : lineViews.length > 0,
    fx_notes: (fx_notes as QuoteOptionView["fx_notes"]).map(({ from, to, source, as_of }) => ({ from, to, source, as_of })),
  };
}

/** Structural mirror of QuoteViewV2Schema (packages/agents pipeline/output.ts) — hand-checked because
 *  apps/web builds standalone without zod or cross-package runtime imports. */
function parseV2(x: unknown): QuoteV2View | null {
  if (!isObj(x) || x.quote_version !== 2 || !isStr(x.quote_currency)) return null;
  if (!Array.isArray(x.options) || x.options.length === 0) return null;
  const assumptions = x.assumptions ?? [];
  if (!Array.isArray(assumptions) || !assumptions.every(isStr)) return null;
  const cargo = x.cargo ?? null;
  if (cargo !== null && !isStr(cargo)) return null;
  const options: QuoteOptionView[] = [];
  for (const raw of x.options) {
    const o = parseOptionV2(raw);
    if (!o) return null;
    options.push(o);
  }
  const first = options[0]!;
  const n = options.length;
  return {
    version: 2,
    headline: `${first.route} · ${first.mode}${n > 1 ? ` · ${n} options` : ""}`,
    total: first.total,
    validity: first.valid_until,
    option_count: n,
    currency: x.quote_currency,
    cargo,
    options,
    assumptions: assumptions as string[],
  };
}

const UNREADABLE: QuoteUnreadableView = {
  version: "unreadable",
  headline: "Quote breakdown unavailable",
  total: null,
  validity: null,
  option_count: 0,
};

/** Discriminate on the row's quote_version (falling back to the snapshot's own marker for pre-0021
 *  rows); a snapshot that fails its version's shape check becomes the unreadable fallback. */
export function buildQuoteView(q: RawQuote): QuoteView {
  const snap = q.breakdown_snapshot;
  const version = q.quote_version ?? (isObj(snap) && snap.quote_version === 2 ? 2 : 1);
  return (version === 2 ? parseV2(snap) : version === 1 ? parseV1(snap) : null) ?? UNREADABLE;
}

function missingFields(detail: unknown): string[] {
  return isObj(detail) && Array.isArray(detail.missing_fields) ? detail.missing_fields.filter(isStr) : [];
}

function first<T>(x: T[] | T | null | undefined): T | null {
  if (Array.isArray(x)) return x[0] ?? null;
  return x ?? null;
}

/**
 * The recipient the send worker derives from quote_requests.from_email — a line-for-line mirror of
 * parseEmailAddress (packages/graph/src/graph-send.ts), applied as scripts/send_outbox.ts applies it
 * (`from_email ? parseEmailAddress(from_email) : null`). Hand-copied because apps/web builds standalone
 * with no cross-package runtime imports (same discipline as the QuoteViewV2 mirror above);
 * dashboard.test.ts asserts it agrees with the real function.
 */
export function sendRecipient(from: string | null): string | null {
  if (!from) return null;
  const last = [...from.matchAll(/<([^<>]*)>/g)].at(-1);
  const rest = last ? from.slice((last.index ?? 0) + last[0].length) : from;
  if (/[<>]/.test(rest)) return null;
  const candidate = (last ? last[1]! : from).trim();
  return /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(candidate) ? candidate : null;
}

/** Pure: map a joined row to the dashboard view model. The quote view is derived entirely from the
 *  breakdown_snapshot, so what the reviewer sees equals the frozen priced quote (P-1C.3 / AC-4). */
export function buildRequestView(row: RawRequestRow): RequestView {
  const quote = first(row.quotes);
  const draft = first(row.drafts);
  return {
    id: row.id,
    status: row.status,
    from_email: row.from_email,
    subject: row.subject,
    body: row.body ?? null,
    created_at: row.created_at,
    archived_at: row.archived_at ?? null,
    escalation_reason: row.escalation_reason,
    missing_fields: missingFields(row.outcome_detail),
    injection_flag: row.injection_flag,
    // the database's parse when selected (live reads); the local mirror only for rows without it
    send_to: row.send_to !== undefined ? row.send_to : sendRecipient(row.from_email),
    approval_fingerprint: row.approval_fingerprint ?? null,
    quote: quote ? buildQuoteView(quote) : null,
    draft: draft
      ? {
          subject: draft.subject,
          body: draft.body,
          send_body: draft.edited_body ?? draft.body,
          simulated_sent_at: draft.simulated_sent_at ?? null,
          sent_at: draft.sent_at ?? null,
        }
      : null,
    extraction: row.extraction ?? null,
  };
}

/** drafts.edited_body is selected because it is what gets sent (claim_for_send: coalesce(edited_body, body)).
 *  The stored extraction is read only for the request on screen (`detail`), never for a whole list page. */
const selectWith = (quotes: "quotes" | "quotes!inner", detail = false) =>
  `id, status, from_email, subject, body, created_at, archived_at, escalation_reason, outcome_detail, injection_flag, send_to, approval_fingerprint, ${quotes}(quote_version, breakdown_snapshot), drafts(subject, body, edited_body, simulated_sent_at, sent_at)${detail ? ", extraction" : ""}`;

/**
 * The narrow slice of a Supabase client this lib actually uses: `from(table).select(...)` plus the
 * filter/order/range calls below, awaited to `{ data, error, count }`. Typed structurally (not as the
 * concrete `SupabaseClient`) so the lib carries NO supabase-js type dependency — it is immune to
 * dependency duplication across the folders-not-workspaces roots, and trivially fakeable in tests.
 * Any real SupabaseClient satisfies it. Predicates go through the generic `filter(column, op, value)`:
 * matching postgrest-js's typed `eq()` against `select(columns: string)` overflows the compiler (TS2589).
 */
export interface RequestsQuery extends PromiseLike<{ data: unknown; error: unknown; count?: number | null }> {
  filter(column: string, operator: string, value: string | null): RequestsQuery;
  /** PostgREST logic tree (`or=(…)`) — used only for the keyset predicate, built from a validated cursor. */
  or(filters: string): RequestsQuery;
  order(column: string, options: { ascending: boolean }): RequestsQuery;
  range(from: number, to: number): RequestsQuery;
}
export interface RequestsReader {
  from(table: string): {
    select(columns: string, options?: { count: "exact"; head: boolean }): RequestsQuery;
  };
}

/**
 * Rows per list page. Far below the API's max_rows (1000, supabase/config.toml), which would otherwise
 * truncate an unbounded read silently — the oldest pending approvals simply vanished (review L3).
 */
export const PAGE_SIZE = 200;

/** Which tab's rows to read. Default: active (not archived) requests of every outcome — the Inbox. */
export interface ListOptions {
  /** 0-based page index — display only (the rows are chosen by the cursors below, never by offset). */
  page?: number;
  /** Keyset cursor: rows OLDER than this (created_at, id) — the previous page's last row. */
  after?: string;
  /** Keyset cursor: rows NEWER than this (created_at, id) — the next page's first row. */
  before?: string;
  /** true → only soft-archived rows (the Archive tab); otherwise only active rows. */
  archived?: boolean;
  /** true → only requests that produced a quote (the Quotations tab), filtered in the query. */
  quotedOnly?: boolean;
  /** The review list's filter (All · Awaiting · Escalated · Flagged), applied in the query so paging stays exact. */
  filter?: ListFilter;
  /** true → also select the stored extraction (the one request on screen). */
  detail?: boolean;
}

export interface RequestPage {
  views: RequestView[];
  page: number;
  /** A further (older) page exists. */
  hasMore: boolean;
  /** Cursor for the next older page (this page's last row), or null. */
  older: string | null;
  /** Cursor for the next newer page (this page's first row), or null on the newest page. */
  newer: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;

/** The keyset cursor of a row: its exact created_at (as PostgREST returned it) and id. */
export function cursorOf(v: { created_at: string; id: string }): string {
  return `${v.created_at}_${v.id}`;
}

/** A cursor from a URL is untrusted: only a strict timestamp + uuid ever reaches a query. */
export function parseCursor(raw: string | undefined): { ts: string; id: string } | null {
  if (!raw) return null;
  const i = raw.lastIndexOf("_");
  const ts = raw.slice(0, i);
  const id = raw.slice(i + 1);
  return i > 0 && TS_RE.test(ts) && UUID_RE.test(id) && !Number.isNaN(Date.parse(ts)) ? { ts, id } : null;
}

/** A review-list filter as query predicates (escalated includes a run that errored: both need a person). */
function withFilter(q: RequestsQuery, filter: ListFilter | undefined): RequestsQuery {
  switch (filter) {
    case "awaiting":
      return q.filter("status", "eq", "awaiting_review");
    case "escalated":
      return q.filter("status", "in", "(escalated,error)");
    case "flagged":
      return q.filter("injection_flag", "eq", "true");
    default:
      return q;
  }
}

/** The tab's base query: RLS scopes it to the caller's tenant; archived, quoted and the filter are applied here. */
function tabQuery(client: RequestsReader, opts: ListOptions): RequestsQuery {
  const q = client.from("quote_requests").select(selectWith(opts.quotedOnly ? "quotes!inner" : "quotes", opts.detail));
  return withFilter(q.filter("archived_at", opts.archived ? "not.is" : "is", null), opts.filter);
}

/** Exact head counts of every review-list filter within a tab (RLS-scoped), never derived from one page. */
export async function tabCountsForTenant(client: RequestsReader, tab: Pick<ListOptions, "archived" | "quotedOnly">): Promise<Record<ListFilter, number>> {
  const count = async (filter: ListFilter): Promise<number> => {
    const base = client.from("quote_requests").select(tab.quotedOnly ? "id, quotes!inner(id)" : "id", { count: "exact", head: true });
    const { count: n, error } = await withFilter(base.filter("archived_at", tab.archived ? "not.is" : "is", null), filter);
    if (error) throw error;
    return n ?? 0;
  };
  const [all, awaiting, escalated, flagged] = await Promise.all((["all", "awaiting", "escalated", "flagged"] as const).map(count));
  return { all: all!, awaiting: awaiting!, escalated: escalated!, flagged: flagged! };
}

/**
 * One page of the caller's requests for a tab, newest first. Keyset paging on (created_at, id) — id
 * breaks created_at ties — so a request that arrives (or is archived) between page loads never makes a
 * row repeat or vanish across pages, as offset paging did (review R2 #9). `after` reads the next older
 * page, `before` the next newer one (read ascending, then reversed). One probe row past the page tells
 * whether a further page exists in that direction, without a count query.
 */
export async function listRequestsForTenant(client: RequestsReader, opts: ListOptions = {}): Promise<RequestPage> {
  let page = Math.max(0, Math.trunc(opts.page ?? 0));
  const after = parseCursor(opts.after);
  const before = after ? null : parseCursor(opts.before);
  let q = tabQuery(client, opts);
  if (after) q = q.or(`created_at.lt."${after.ts}",and(created_at.eq."${after.ts}",id.lt."${after.id}")`);
  if (before) q = q.or(`created_at.gt."${before.ts}",and(created_at.eq."${before.ts}",id.gt."${before.id}")`);
  const ascending = before !== null;
  const { data, error } = await q
    .order("created_at", { ascending })
    .order("id", { ascending })
    .range(0, PAGE_SIZE);
  if (error) throw error;
  const rows = data as unknown as RawRequestRow[];
  const more = rows.length > PAGE_SIZE;
  const pageRows = rows.slice(0, PAGE_SIZE);
  if (ascending) pageRows.reverse();
  const views = pageRows.map(buildRequestView);
  const firstRow = views[0];
  const lastRow = views.at(-1);
  if (before) {
    if (!more) page = 0; // nothing newer than this page: it is the newest page
    return { views, page, hasMore: lastRow !== undefined, older: lastRow ? cursorOf(lastRow) : null, newer: more && firstRow ? cursorOf(firstRow) : null };
  }
  const older = more && lastRow ? cursorOf(lastRow) : null;
  return { views, page, hasMore: more, older, newer: after && firstRow ? cursorOf(firstRow) : null };
}

const UUID = UUID_RE;

/** One request by id under the same tab filter — so a link to a request beyond the current page still
 *  opens it. null when it is not visible to the caller or not in this tab; a non-uuid is never queried. */
export async function getRequestForTenant(client: RequestsReader, id: string, opts: ListOptions = {}): Promise<RequestView | null> {
  if (!UUID.test(id)) return null;
  const { data, error } = await tabQuery(client, opts).filter("id", "eq", id).range(0, 0);
  if (error) throw error;
  const row = (data as unknown as RawRequestRow[])[0];
  return row ? buildRequestView(row) : null;
}

/** One search param as a string (the first, if repeated); undefined when absent. */
export function param(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

/** The 1-based `?page=` search param as a 0-based page index; anything else is the first page. */
export function pageIndex(raw: string | string[] | undefined): number {
  const s = Array.isArray(raw) ? raw[0] : raw;
  return s !== undefined && /^\d+$/.test(s) && Number(s) >= 1 ? Number(s) - 1 : 0;
}

/** Subtitle count for a list page: "3 requests" when it all fits on one page, "quotes 201–400" once paged. */
export function pageSummary(p: Pick<RequestPage, "views" | "page" | "hasMore">, noun: string): string {
  const n = p.views.length;
  if (p.page === 0 && !p.hasMore) return `${n} ${noun}${n === 1 ? "" : "s"}`;
  const from = p.page * PAGE_SIZE;
  return `${noun}s ${from + 1}–${from + n}`;
}

/** The requests that produced a quote — the Quotations tab list (escalations are Inbox-only). */
export function quotationsOnly(views: RequestView[]): RequestView[] {
  return views.filter((v) => v.quote !== null);
}

/** Active = not soft-archived. The Inbox/Quotations tabs show only active requests. */
export function activeOnly(views: RequestView[]): RequestView[] {
  return views.filter((v) => v.archived_at === null);
}

/** Archived = soft-archived — the Archive tab. */
export function archivedOnly(views: RequestView[]): RequestView[] {
  return views.filter((v) => v.archived_at !== null);
}

export interface NavCounts {
  inbox: number;
  quotes: number;
  archive: number;
}

/** Sidebar pip counts: open (non-sent) active requests, quotes awaiting approval, archived total —
 *  exact head counts in the database (RLS-scoped), never derived from one page of rows. */
export async function navCountsForTenant(client: RequestsReader): Promise<NavCounts> {
  const head = (columns: string) => client.from("quote_requests").select(columns, { count: "exact", head: true });
  const count = async (q: RequestsQuery): Promise<number> => {
    const { count: n, error } = await q;
    if (error) throw error;
    return n ?? 0;
  };
  const [inbox, quotes, archive] = await Promise.all([
    count(head("id").filter("archived_at", "is", null).filter("status", "neq", "sent")),
    count(head("id, quotes!inner(id)").filter("archived_at", "is", null).filter("status", "eq", "awaiting_review")),
    count(head("id").filter("archived_at", "not.is", null)),
  ]);
  return { inbox, quotes, archive };
}
