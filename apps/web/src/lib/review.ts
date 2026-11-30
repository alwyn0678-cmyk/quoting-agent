/**
 * Pure logic of the review screen: the quotation's Lowest / Fastest labels, the keyboard map, the list's groups,
 * filters and search. Rendering lives in app/components/review/*; everything here is tested in review.test.ts.
 */

// ── Lowest / Fastest ─────────────────────────────────────────────────────────────────────────────

export type OptionTag = "Lowest" | "Fastest";

/**
 * Labels derived from the figures alone: "Lowest" on the option(s) with the smallest all-in total (exact minor
 * units, one currency), "Fastest" on the shortest known transit. A label is given only when it distinguishes: two
 * or more options compared and not all equal.
 */
export function optionTags(options: { total_minor: string; currency: string; transit_days: number | null }[]): OptionTag[][] {
  const tags: OptionTag[][] = options.map(() => []);
  if (options.length < 2) return tags;
  if (new Set(options.map((o) => o.currency)).size === 1 && options.every((o) => /^\d+$/.test(o.total_minor))) {
    const totals = options.map((o) => BigInt(o.total_minor));
    const min = totals.reduce((a, b) => (b < a ? b : a));
    if (totals.some((t) => t !== min)) totals.forEach((t, i) => t === min && tags[i]!.push("Lowest"));
  }
  const known = options.map((o, i) => [o.transit_days, i] as const).filter((x): x is readonly [number, number] => x[0] !== null);
  if (known.length >= 2) {
    const min = Math.min(...known.map(([d]) => d));
    if (known.some(([d]) => d !== min)) known.forEach(([d, i]) => d === min && tags[i]!.push("Fastest"));
  }
  return tags;
}

// ── Keyboard ─────────────────────────────────────────────────────────────────────────────────────

/** The approve form's id: the button, the phone's sticky bar and the A key all submit this one form. */
export const APPROVE_FORM_ID = "approve-form";

export type Intent =
  | { kind: "move"; delta: 1 | -1 }
  | { kind: "approve"; formId: string }
  | { kind: "receipt" }
  | { kind: "escape" }
  | { kind: "search" };

export interface KeyInput {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  /** Focus is in an input, textarea, select or contenteditable. */
  inEditable: boolean;
  /** Focus is in the command palette's own input (⌘K there is the palette's; in any other field it is that field's). */
  inSearch?: boolean;
  /** The key is held down (auto-repeat): never an approval, never a receipt toggle. */
  repeat?: boolean;
  isComposing?: boolean;
}

export interface KeyContext {
  /** The approve control is on screen (a reviewer or owner, and an approvable request). */
  canApprove: boolean;
  /** The selected request has receipts to show. */
  hasReceipts: boolean;
}

export function keyIntent(e: KeyInput, ctx: KeyContext): Intent | null {
  if (e.isComposing) return null;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if ((e.metaKey || e.ctrlKey) && !e.altKey && key === "k") return e.inEditable && !e.inSearch ? null : { kind: "search" };
  if (key === "Escape") return { kind: "escape" };
  if (e.inEditable || e.metaKey || e.ctrlKey || e.altKey) return null;
  switch (key) {
    case "j":
      return { kind: "move", delta: 1 };
    case "k":
      return { kind: "move", delta: -1 };
    case "/":
      return { kind: "search" };
    case "a":
      return ctx.canApprove && !e.repeat ? { kind: "approve", formId: APPROVE_FORM_ID } : null;
    case "r":
      return ctx.hasReceipts && !e.repeat ? { kind: "receipt" } : null;
    default:
      return null;
  }
}

/** What the review screen knows when a key arrives. */
export interface ReviewKeyState {
  /** Row ids in display order, after the search. */
  visibleIds: readonly string[];
  /** Where the selection is (moves at once on J/K). */
  activeId: string | null;
  /** The request the server rendered — whose approve form is on screen. */
  selectedId: string | null;
  /** The role may approve and the request is approvable. */
  canApprove: boolean;
  /** The approve form is in the document. */
  approveFormPresent: boolean;
  hasReceipts: boolean;
  receiptOpen: boolean;
  /** A modal dialog owns the keyboard (modal.ts: the ⌘K palette, the receipt sheet): no page key acts. */
  modalOpen: boolean;
}

export type ReviewAction =
  | { type: "navigate"; id: string; focusRow: boolean }
  | { type: "submit"; formId: string }
  | { type: "toggleReceipt" }
  | { type: "closeReceipt" };

/**
 * What a key does on the review screen. A submits the approve form only when it is on screen AND belongs to the
 * selection: after J/K the selection moves at once but the form is still the previous request's until the server's
 * render arrives, so A then does nothing (never approves the request being left). J/K with the receipt open close it
 * and move focus to the new row (the drawer's focus would otherwise be lost). / and ⌘K are the shell's.
 */
export function reviewKeyAction(e: KeyInput, s: ReviewKeyState): ReviewAction | null {
  if (s.modalOpen) return null;
  const intent = keyIntent(e, { canApprove: s.canApprove && s.approveFormPresent, hasReceipts: s.hasReceipts });
  if (!intent) return null;
  switch (intent.kind) {
    case "move": {
      const next = moveSelection(s.visibleIds, s.activeId, intent.delta);
      return next !== null && next !== s.activeId ? { type: "navigate", id: next, focusRow: s.receiptOpen } : null;
    }
    case "approve":
      return s.activeId === s.selectedId ? { type: "submit", formId: intent.formId } : null;
    case "receipt":
      return { type: "toggleReceipt" };
    case "escape":
      return s.receiptOpen ? { type: "closeReceipt" } : null;
    case "search":
      return null;
  }
}

/** Approve only what the reviewer can see will be sent: the role may approve, the request awaits review, a readable
 *  quote, a draft, a recipient and the fingerprint of this exact view (approve_request refuses it if anything changed). */
export function approvable(
  r: { status: string; quote: { version: 1 | 2 | "unreadable" } | null; draft: object | null; send_to: string | null; approval_fingerprint: string | null },
  canReview: boolean,
): boolean {
  return canReview && r.status === "awaiting_review" && !!r.quote && r.quote.version !== "unreadable" && !!r.draft && !!r.send_to && !!r.approval_fingerprint;
}

/** A plain primary click (no modifier): it follows the link in place, so the selection may move with it. */
export function isPlainClick(e: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

/** The next selection in the visible order; stops at the ends. With nothing selected, J is the first, K the last. */
export function moveSelection(ids: readonly string[], current: string | null, delta: 1 | -1): string | null {
  if (ids.length === 0) return null;
  const at = current === null ? -1 : ids.indexOf(current);
  if (at < 0) return delta === 1 ? ids[0]! : ids[ids.length - 1]!;
  return ids[Math.min(ids.length - 1, Math.max(0, at + delta))]!;
}

// ── List: groups, filters, search ───────────────────────────────────────────────────────────────

export interface ListRow {
  id: string;
  status: string;
  flag: boolean;
  /** The text the search box matches: sender, subject, route. */
  search: string;
}

export type GroupKey = "needs" | "escalated" | "progress" | "sent";
export const GROUP_LABEL: Record<GroupKey, string> = {
  needs: "Needs you",
  escalated: "Escalated · needs a person",
  progress: "In progress",
  sent: "Approved",
};

const GROUP_OF: Record<string, GroupKey> = {
  awaiting_review: "needs",
  escalated: "escalated",
  error: "escalated",
  received: "progress",
  processing: "progress",
  sending: "progress",
  sent: "sent",
};

/** Rows grouped by what they need, in GROUP_LABEL order; empty groups are dropped; loaded order kept inside. */
export function groupRows<T extends ListRow>(rows: readonly T[]): { key: GroupKey; label: string; rows: T[] }[] {
  const order: GroupKey[] = ["needs", "escalated", "progress", "sent"];
  return order
    .map((key) => ({ key, label: GROUP_LABEL[key], rows: rows.filter((r) => (GROUP_OF[r.status] ?? "progress") === key) }))
    .filter((g) => g.rows.length > 0);
}

export type ListFilter = "all" | "awaiting" | "escalated" | "flagged";
export const LIST_FILTERS: readonly ListFilter[] = ["all", "awaiting", "escalated", "flagged"];
const FILTER_LABEL: Record<ListFilter, string> = { all: "All", awaiting: "Awaiting", escalated: "Escalated", flagged: "Flagged" };

export function parseFilter(raw: string | string[] | undefined): ListFilter {
  const s = Array.isArray(raw) ? raw[0] : raw;
  return (LIST_FILTERS as readonly string[]).includes(s ?? "") ? (s as ListFilter) : "all";
}

export function filterCounts(counts: Record<ListFilter, number>): { key: ListFilter; label: string; count: number }[] {
  return LIST_FILTERS.map((key) => ({ key, label: FILTER_LABEL[key], count: counts[key] }));
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Rows whose search text holds every word of the query (case- and accent-insensitive). Stage 1 searches the loaded
 *  list only; a later stage backs the same box with a tenant-scoped RPC. */
export function matchSearch<T extends { search: string }>(rows: readonly T[], query: string): T[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...rows];
  return rows.filter((r) => {
    const hay = fold(r.search);
    return words.every((w) => hay.includes(w));
  });
}

/** A route line as the list shows it: the two codes when both ends carry one ("Shanghai (CNSHA) → Rotterdam (NLRTM)"
 *  → "CNSHA → NLRTM"), else the route as written. */
export function laneCodes(route: string): string {
  const m = /^[^()]*\(([A-Z0-9][A-Z0-9 -]{1,11})\)\s*→\s*[^()]*\(([A-Z0-9][A-Z0-9 -]{1,11})\)/.exec(route);
  return m ? `${m[1]} → ${m[2]}` : route;
}

/** A review-screen link: the tab's route with the selection, the filter (when not All) and the list position. */
export function reviewHref(base: string, p: { sel?: string | null; f?: ListFilter; after?: string | null; before?: string | null; page?: number }): string {
  const qs = new URLSearchParams();
  if (p.sel) qs.set("sel", p.sel);
  if (p.f && p.f !== "all") qs.set("f", p.f);
  if (p.after) qs.set("after", p.after);
  if (p.before) qs.set("before", p.before);
  if (p.page && p.page > 0) qs.set("page", String(p.page + 1));
  const s = qs.toString();
  return s ? `${base}?${s}` : base;
}

/** The rows as the list shows them — the search applied, then grouped — which is the order J/K walk and the
 *  "N of M" counts in. */
export function displayOrder<T extends ListRow>(rows: readonly T[], query: string): T[] {
  return groupRows(matchSearch(rows, query)).flatMap((g) => g.rows);
}

/** The sender as people read it: the display name before "<…>", unquoted; else the bare address. */
export function senderName(from: string | null): string {
  if (!from) return "(unknown sender)";
  const lt = from.lastIndexOf("<");
  const name = (lt > 0 ? from.slice(0, lt) : "").trim().replace(/^"(.*)"$/, "$1").trim();
  if (name) return name;
  const addr = /<([^<>]*)>/.exec(from)?.[1]?.trim();
  return addr || from.trim();
}
