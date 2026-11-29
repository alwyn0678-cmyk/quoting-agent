/**
 * The ⌘K search (dashboard Stage 4, migration 0044 dashboard_search): a tenant-scoped, role-checked read that matches
 * every word of the query, literally, against what each request already stores (its subject, sender, lane and the
 * company its signature names) and each sender's header. This file mirrors the query rule (so the box never asks for what
 * the database would refuse to look for), parses the answer keeping exactly the keys the palette knows, and marks the
 * query's words in a snippet — as text, the words verbatim (case and accents aside, as the database folds them), never
 * fuzzy. Rendering: app/components/CommandPalette.tsx.
 */

/** The longest query the database takes (0044: longer is refused with 22023); the box stops there. */
export const SEARCH_MAX = 120;

/** The database's fold (search_fold): lowercase, NFD, combining marks U+0300–U+036F removed. */
export function fold(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

const cp = (s: string) => [...s].length;

/** The query's words as the database takes them: folded, split on whitespace, ≥ 2 characters, first 8, no repeats. */
export function searchWords(q: string): string[] {
  const out: string[] = [];
  for (const w of fold(q).split(/[\t\n\v\f\r ]+/)) {
    if (cp(w) >= 2 && !out.includes(w)) out.push(w);
    if (out.length === 8) break;
  }
  return out;
}

/** Worth asking: within the length and one word with a run of three letters or digits (what the trigram index can use). */
export function isSearchable(q: string): boolean {
  return cp(q) <= SEARCH_MAX && searchWords(q).some((w) => /[\p{L}\p{N}]{3}/u.test(w));
}

// ── the answer ───────────────────────────────────────────────────────────────────────────────────────────────────
export type ResultType = "customer" | "request" | "quote";
export type ResultField = "sender" | "subject" | "lane" | "company";
interface ResultBase {
  id: string;
  /** customer: the latest display name, else the address; request/quote: the email's subject (null: none) */
  title: string | null;
  /** the sender's address (or the header as written when it holds none) */
  subtitle: string;
  /** the matched field, as text (at most 120 characters around the match, "…" where cut) */
  snippet: string | null;
  field: ResultField;
  /** customer: last contact; request/quote: received */
  at: string;
}
export type SearchResult =
  | (ResultBase & { type: "customer"; count: number })
  | (ResultBase & { type: "request" | "quote"; status: string; archived: boolean; lane: string | null; mode: string | null; total_minor: string | null; currency: string | null });

class Untrusted extends Error {}
const fail = (): never => {
  throw new Untrusted();
};
const obj = (x: unknown): Record<string, unknown> => (typeof x === "object" && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : fail());
const text = (max: number) => (x: unknown): string => (typeof x === "string" && cp(x) <= max ? x : fail());
const textOrNull = (max: number) => (x: unknown): string | null => (x === null ? null : text(max)(x));
const instant = (x: unknown): string => (typeof x === "string" && /^\d{4}-\d{2}-\d{2}T/.test(x) && !Number.isNaN(Date.parse(x)) ? x : fail());
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIELDS: readonly ResultField[] = ["sender", "subject", "lane", "company"];

function resultOf(r: Record<string, unknown>): SearchResult {
  const base = {
    title: textOrNull(160)(r.title),
    subtitle: text(320)(r.subtitle),
    snippet: textOrNull(122)(r.snippet),
    field: (FIELDS as readonly unknown[]).includes(r.field) ? (r.field as ResultField) : fail(),
    at: instant(r.at),
  };
  if (r.type === "customer") {
    const id = typeof r.id === "string" && /^[0-9a-f]{32}$/.test(r.id) ? r.id : fail();
    const count = typeof r.count === "number" && Number.isInteger(r.count) && r.count >= 1 ? r.count : fail();
    return { type: "customer", id, ...base, count };
  }
  if (r.type !== "request" && r.type !== "quote") fail();
  const id = typeof r.id === "string" && UUID.test(r.id) ? r.id : fail();
  const status = typeof r.status === "string" && /^[a-z_]{1,24}$/.test(r.status) ? r.status : fail();
  const archived = typeof r.archived === "boolean" ? r.archived : fail();
  const mode = r.mode === null ? null : typeof r.mode === "string" && /^[A-Z]{2,10}$/.test(r.mode) ? r.mode : fail();
  let total_minor: string | null = null;
  let currency: string | null = null;
  if (r.type === "quote") {
    total_minor = typeof r.total_minor === "string" && /^\d{1,19}$/.test(r.total_minor) ? r.total_minor : fail();
    currency = typeof r.currency === "string" && /^[A-Z]{3}$/.test(r.currency) ? r.currency : fail();
  }
  return { type: r.type as "request" | "quote", id, ...base, status, archived, lane: textOrNull(100)(r.lane), mode, total_minor, currency };
}

/** dashboard_search's answer, keeping only the keys the palette knows; a bad row is dropped; null when its shape is wrong. */
export function parseSearch(x: unknown): SearchResult[] | null {
  try {
    const o = obj(x);
    if (!Array.isArray(o.results)) fail();
    const out: SearchResult[] = [];
    for (const e of o.results as unknown[]) {
      try {
        out.push(resultOf(obj(e)));
      } catch (err) {
        if (!(err instanceof Untrusted)) throw err;
      }
    }
    return out;
  } catch (e) {
    if (e instanceof Untrusted) return null;
    throw e;
  }
}

/** Where a result opens: a customer's page; a request on the inbox (quotations for a quote), or the archive once archived. */
export function resultHref(r: SearchResult): string {
  if (r.type === "customer") return `/customers/${r.id}`;
  if (r.archived) return `/archive?sel=${r.id}`;
  return `${r.type === "quote" ? "/quotes" : "/inbox"}?sel=${r.id}`;
}

export interface SearchReader {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}

/** The caller's results; [] for a query not worth asking. Throws the RPC's error or an untrustworthy answer. */
export async function runSearch(client: SearchReader, q: string): Promise<SearchResult[]> {
  if (!isSearchable(q)) return [];
  const { data, error } = await client.rpc("dashboard_search", { p_query: q });
  if (error) throw error;
  const r = parseSearch(data);
  if (!r) throw new Error("The search answered in a shape this palette does not recognise.");
  return r;
}

// ── marking the words ────────────────────────────────────────────────────────────────────────────────────────────
export interface Part {
  text: string;
  hit: boolean;
}

/** The text folded character by character, with each folded unit's code point in the original. */
function foldMap(chars: string[]): { folded: string; at: number[] } {
  let folded = "";
  const at: number[] = [];
  chars.forEach((c, i) => {
    for (const u of fold(c)) {
      folded += u;
      for (let k = 0; k < u.length; k++) at.push(i);
    }
  });
  return { folded, at };
}

/**
 * The text split into parts, the query's words marked wherever the text holds them exactly (after the database's fold —
 * "sao" marks "São"); overlapping marks merge. Strings only: the palette renders them as text nodes, never as HTML.
 */
export function highlight(text: string, query: string): Part[] {
  const chars = [...text];
  const words = searchWords(query);
  const { folded, at } = foldMap(chars);
  const ranges: [number, number][] = [];
  for (const w of words) {
    for (let i = folded.indexOf(w); i >= 0; i = folded.indexOf(w, i + 1)) ranges.push([at[i]!, at[i + w.length - 1]! + 1]);
  }
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  const parts: Part[] = [];
  let pos = 0;
  for (const [s, e] of merged) {
    if (s > pos) parts.push({ text: chars.slice(pos, s).join(""), hit: false });
    parts.push({ text: chars.slice(s, e).join(""), hit: true });
    pos = e;
  }
  if (pos < chars.length || parts.length === 0) parts.push({ text: chars.slice(pos).join(""), hit: false });
  return parts.filter((p) => p.text !== "");
}

/** The snippet as the palette shows it: whole when short, else `max` characters around the first word found, "…" where cut. */
export function snippetWindow(text: string, query: string, max: number): string {
  const chars = [...text];
  if (chars.length <= max) return text;
  const { folded, at } = foldMap(chars);
  const first = searchWords(query).map((w) => folded.indexOf(w)).filter((i) => i >= 0).sort((a, b) => a - b)[0];
  const pos = first === undefined ? 0 : at[first]!;
  const start = Math.max(0, Math.min(pos - Math.floor(max / 3), chars.length - max));
  const end = start + max;
  return `${start > 0 ? "…" : ""}${chars.slice(start, end).join("")}${end < chars.length ? "…" : ""}`;
}

// ── typing ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** Calls `fn` once typing has paused for `ms`, with the latest value; cancel() drops a pending call. */
export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): { call: (...args: A) => void; cancel: () => void } {
  let t: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    if (t !== undefined) clearTimeout(t);
    t = undefined;
  };
  return {
    call: (...args: A) => {
      cancel();
      t = setTimeout(() => {
        t = undefined;
        fn(...args);
      }, ms);
    },
    cancel,
  };
}

/** Numbers each question; an answer is shown only if no newer question was asked since. */
export function latestOnly(): { next: () => number; isLatest: (n: number) => boolean } {
  let current = 0;
  return { next: () => ++current, isLatest: (n) => n === current };
}
