/**
 * Customers (dashboard Stage 4, migration 0044): every sender, derived from the stored requests — nothing new is captured.
 * The database owns the figures (customer_list / customer_detail: tenant-scoped, role-checked, allowlisted; no buy
 * amount, margin or cost ever leaves it); this file mirrors the rules that name a customer, so the review screen can link a
 * sender to its customer page, and parses the two payloads keeping exactly the keys the pages know (fail closed; one bad
 * row is dropped, never the page). customers.test.ts runs the database's own case table.
 *
 * The sender rule — one customer per ADDRESS:
 *   - the address is the one a reply goes to (the database's send_to, 0031): the last <…> group, else the bare header,
 *     trimmed of the database's own whitespace (PG_SPACE — not JavaScript's \s, which differs);
 *   - its ASCII letters A–Z are lowercased: "Jane.Doe@Acme.example" and "jane.doe@acme.example" are one customer;
 *   - nothing else is merged: a plus tag (jane+quotes@) is another address (shown as "possibly the same mailbox"), dots stay,
 *     a non-ASCII letter keeps its case, and the display name is never part of the identity;
 *   - a header with no readable address — or one over 320 octets — is no customer: those requests are counted, not listed.
 * The page's key is the first 32 hex of the address's SHA-256, so addresses stay out of URLs and logs. The review screen
 * builds it from the database's own send_to (customerKeyFromSendTo), never from this mirror.
 */
import { dayMonthYear } from "./fields";
import { LANGUAGES, type Language } from "./settings";

/** Postgres's \s on the database's ctype: the code points the address parse trims and refuses. JavaScript's \s is not
 *  this set (it has U+FEFF; it lacks U+001C–U+001F and U+0085). The proof checks this list against the database, and
 *  customers.test.ts checks it against the proof. */
export const PG_SPACE: readonly number[] = [
  9, 10, 11, 12, 13, 28, 29, 30, 31, 32, 133, 160, 5760, 8192, 8193, 8194, 8195, 8196, 8197, 8198, 8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288,
];
const SP = PG_SPACE.map((c) => `\\u{${c.toString(16)}}`).join("");
const TRIM = new RegExp(`^[${SP}]+|[${SP}]+$`, "gu");
const ADDRESS = new RegExp(`^[^@${SP}<>]+@[^@${SP}<>]+\\.[^@${SP}<>]+$`, "u");
/** The longest address that is a customer, in UTF-8 octets (the database's bound). */
export const ADDRESS_MAX_OCTETS = 320;
const octets = (s: string) => new TextEncoder().encode(s).length;

/** How the sender wrote the address (case kept), or null when the header holds none. The database's sender_spelling. */
export function senderSpelling(from: string | null): string | null {
  if (from === null) return null;
  const m = /^(.*)<([^<>]*)>([^<>]*)$/su.exec(from);
  let a: string;
  if (m) a = m[2]!.replace(TRIM, "");
  else if (/[<>]/.test(from)) return null;
  else a = from.replace(TRIM, "");
  return ADDRESS.test(a) && octets(a) <= ADDRESS_MAX_OCTETS ? a : null;
}

const lowerAscii = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** The customer's identity: the address with A–Z lowercased (only ASCII, as the database does). */
export function customerAddress(from: string | null): string | null {
  const a = senderSpelling(from);
  return a === null ? null : lowerAscii(a);
}

/** The customer from the database's own parse of a request's sender (its send_to column): A–Z lowercased, at most 320
 *  octets — so the review screen links to exactly the customer the database lists, whatever the header holds. */
export function customerAddressFromSendTo(sendTo: string | null): string | null {
  if (sendTo === null) return null;
  return octets(sendTo) <= ADDRESS_MAX_OCTETS ? lowerAscii(sendTo) : null;
}

/** The key of a request's customer, from the database's send_to (null when it is no customer). */
export async function customerKeyFromSendTo(sendTo: string | null): Promise<string | null> {
  const a = customerAddressFromSendTo(sendTo);
  return a === null ? null : customerKey(a);
}

const spaces = (s: string) => s.replace(/[\t\n\v\f\r ]+/g, " ").replace(/^ +| +$/g, "");

/** The display name before the address: whitespace collapsed, quotes removed, 120 characters; null when none. */
export function customerName(from: string | null): string | null {
  if (!from) return null;
  const m = /^(.*)<([^<>]*)>([^<>]*)$/s.exec(from);
  if (!m || senderSpelling(from) === null) return null;
  const name = [...spaces(spaces(m[1]!).replace(/^"(.*)"$/s, "$1"))].slice(0, 120).join("");
  return name === "" ? null : name;
}

/** The customer page's key: the first 32 hex of the address's SHA-256 (UTF-8). */
export async function customerKey(address: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(address));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

/** The address without its plus tag — a hint that two addresses may be one mailbox, never a merge. */
export function customerMailbox(address: string): string {
  return address.replace(/^([^@+]*)\+[^@]*@/, "$1@");
}

/** The drafted reply's subject word per language (packages/core phrasebook "subject"; 0044 draft_language). */
const SUBJECT_WORD: Record<Language, string> = { en: "Quotation ", nl: "Offerte ", de: "Angebot ", es: "Cotización ", pt: "Cotação ", zh: "报价 " };

/** The language a reply was drafted in, read from its subject; null for anything else. */
export function draftLanguage(subject: string | null): Language | null {
  if (subject === null) return null;
  return LANGUAGES.find((l) => subject.startsWith(SUBJECT_WORD[l])) ?? null;
}

// ── the payloads ─────────────────────────────────────────────────────────────────────────────────────────────────
export interface CustomerSummary {
  key: string;
  address: string;
  domain: string;
  name: string | null;
  first_at: string;
  last_at: string;
  requests: number;
  /** awaiting review + sending + sent (as the Overview counts "quoted") */
  quoted: number;
  /** awaiting review and not archived */
  awaiting: number;
  escalated: number;
  /** received, processing or a run error */
  other: number;
  languages: { language: Language; n: number }[];
  modes: { mode: string; n: number }[];
  lanes: { lane: string; n: number }[];
}
export interface CustomerList { total: number; unreadable: number; offset: number; limit: number; items: CustomerSummary[] }
export interface HistoryItem {
  id: string;
  subject: string | null;
  received_at: string;
  status: string;
  reason: string | null;
  archived: boolean;
  flagged: boolean;
  mode: string | null;
  lane: string | null;
  language: Language | null;
  /** The customer-facing total of the first option (sell, as the review list shows it) — never a buy amount or a margin. */
  quote: { total_minor: string; currency: string; options: number; valid_until: string } | null;
}
export interface CustomerPage {
  customer: CustomerSummary & { names: string[]; spellings: string[] };
  related: { key: string; address: string; requests: number; last_at: string }[];
  history: { total: number; offset: number; limit: number; items: HistoryItem[] };
}

class Untrusted extends Error {}
const fail = (): never => {
  throw new Untrusted();
};
const obj = (x: unknown): Record<string, unknown> => (typeof x === "object" && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : fail());
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : fail());
const count = (x: unknown): number => (typeof x === "number" && Number.isInteger(x) && x >= 0 ? x : fail());
const bool = (x: unknown): boolean => (typeof x === "boolean" ? x : fail());
const instant = (x: unknown): string => (typeof x === "string" && /^\d{4}-\d{2}-\d{2}T/.test(x) && !Number.isNaN(Date.parse(x)) ? x : fail());
const day = (x: unknown): string => (typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : fail());
/** Text the page shows as text: a string of at most `max` characters (code points), or null where allowed. */
const text = (max: number) => (x: unknown): string => (typeof x === "string" && [...x].length <= max ? x : fail());
const textOrNull = (max: number) => (x: unknown): string | null => (x === null ? null : text(max)(x));
export const KEY = /^[0-9a-f]{32}$/;
const key = (x: unknown): string => (typeof x === "string" && KEY.test(x) ? x : fail());
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (x: unknown): string => (typeof x === "string" && UUID.test(x) ? x : fail());
const address = (x: unknown): string => (typeof x === "string" && ADDRESS.test(x) && octets(x) <= ADDRESS_MAX_OCTETS ? x : fail());
const mode = (x: unknown): string => (typeof x === "string" && /^[A-Z]{2,10}$/.test(x) ? x : fail());
const modeOrNull = (x: unknown): string | null => (x === null ? null : mode(x));
const language = (x: unknown): Language => ((LANGUAGES as readonly unknown[]).includes(x) ? (x as Language) : fail());
const status = (x: unknown): string => (typeof x === "string" && /^[a-z_]{1,24}$/.test(x) ? x : fail());
const reason = (x: unknown): string | null => (x === null ? null : typeof x === "string" && /^[a-z][a-z_]{0,59}$/.test(x) ? x : fail());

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

function summaryOf(r: Record<string, unknown>): CustomerSummary {
  return {
    key: key(r.key),
    address: address(r.address),
    domain: text(255)(r.domain),
    name: textOrNull(120)(r.name),
    first_at: instant(r.first_at),
    last_at: instant(r.last_at),
    requests: count(r.requests),
    quoted: count(r.quoted),
    awaiting: count(r.awaiting),
    escalated: count(r.escalated),
    other: count(r.other),
    languages: rows(r.languages, (l) => ({ language: language(l.language), n: count(l.n) })),
    modes: rows(r.modes, (m) => ({ mode: mode(m.mode), n: count(m.n) })),
    lanes: rows(r.lanes, (l) => ({ lane: text(100)(l.lane), n: count(l.n) })),
  };
}

function quoteOf(x: unknown): HistoryItem["quote"] {
  if (x === null) return null;
  const q = obj(x);
  const total = typeof q.total_minor === "string" && /^\d{1,19}$/.test(q.total_minor) ? q.total_minor : fail();
  const currency = typeof q.currency === "string" && /^[A-Z]{3}$/.test(q.currency) ? q.currency : fail();
  const options = typeof q.options === "number" && Number.isInteger(q.options) && q.options >= 1 ? q.options : fail();
  return { total_minor: total, currency, options, valid_until: day(q.valid_until) };
}

/** customer_list's payload, keeping only the keys the list knows; null when its shape is wrong. */
export function parseCustomerList(x: unknown): CustomerList | null {
  try {
    const o = obj(x);
    return { total: count(o.total), unreadable: count(o.unreadable), offset: count(o.offset), limit: count(o.limit), items: rows(o.items, summaryOf) };
  } catch (e) {
    if (e instanceof Untrusted) return null;
    throw e;
  }
}

/** customer_detail's payload, keeping only the keys the page knows; null when its shape is wrong. */
export function parseCustomerPage(x: unknown): CustomerPage | null {
  try {
    const o = obj(x);
    const c = obj(o.customer);
    const h = obj(o.history);
    const names = arr(c.names).flatMap((n) => (typeof n === "string" && [...n].length <= 120 ? [n] : []));
    const spellings = arr(c.spellings).flatMap((s) => (typeof s === "string" && s.length <= 320 ? [s] : []));
    return {
      customer: { ...summaryOf(c), names, spellings },
      related: rows(o.related, (r) => ({ key: key(r.key), address: address(r.address), requests: count(r.requests), last_at: instant(r.last_at) })),
      history: {
        total: count(h.total), offset: count(h.offset), limit: count(h.limit),
        items: rows(h.items, (i) => ({
          id: uuid(i.id), subject: textOrNull(160)(i.subject), received_at: instant(i.received_at), status: status(i.status), reason: reason(i.reason),
          archived: bool(i.archived), flagged: bool(i.flagged), mode: modeOrNull(i.mode), lane: textOrNull(100)(i.lane),
          language: i.language === null ? null : language(i.language), quote: quoteOf(i.quote),
        })),
      },
    };
  } catch (e) {
    if (e instanceof Untrusted) return null;
    throw e;
  }
}

export interface CustomersReader {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}

export const LIST_PAGE = 50;
export const HISTORY_PAGE = 50;

/** One page of the caller's customers. Throws the RPC's error, or when the payload cannot be trusted. */
export async function readCustomers(client: CustomersReader, page: number): Promise<CustomerList> {
  const { data, error } = await client.rpc("customer_list", { p_offset: page * LIST_PAGE, p_limit: LIST_PAGE });
  if (error) throw error;
  const list = parseCustomerList(data);
  if (!list) throw new Error("The customers could not be read: the database returned a list this page does not recognise.");
  return list;
}

/** A customer's page, or null when the caller's company has no such customer (QA404 — or a key of another company). */
export async function readCustomer(client: CustomersReader, key: string, page: number): Promise<CustomerPage | null> {
  if (!KEY.test(key)) return null;
  const { data, error } = await client.rpc("customer_detail", { p_key: key, p_offset: page * HISTORY_PAGE, p_limit: HISTORY_PAGE });
  if (error) {
    if ((error as { code?: string }).code === "QA404") return null;
    throw error;
  }
  const c = parseCustomerPage(data);
  if (!c) throw new Error("The customer could not be read: the database returned a page this view does not recognise.");
  return c;
}

// ── links and time ───────────────────────────────────────────────────────────────────────────────────────────────
/** A history row opens on the review screen it is on: the inbox, or the archive once archived. */
export function historyHref(i: { id: string; archived: boolean }): string {
  return `${i.archived ? "/archive" : "/inbox"}?sel=${encodeURIComponent(i.id)}`;
}

export function customersHref(page: number): string {
  return page > 0 ? `/customers?page=${page + 1}` : "/customers";
}

export function customerHref(key: string, page = 0): string {
  return page > 0 ? `/customers/${key}?page=${page + 1}` : `/customers/${key}`;
}

/** "?page=3" → 2 (0-based); anything else 0. */
export function pageParam(raw: string | string[] | undefined): number {
  const s = Array.isArray(raw) ? raw[0] : raw;
  const n = s !== undefined && /^\d{1,5}$/.test(s) ? Number(s) - 1 : 0;
  return n > 0 ? n : 0;
}

/** How long ago, in words: "just now", "45 min ago", "5 h ago", "2 days ago", then the date. */
export function sinceLabel(iso: string, now: Date): string {
  const s = Math.max(0, (now.getTime() - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 30 * 86400) return `${Math.floor(s / 86400)} day${Math.floor(s / 86400) === 1 ? "" : "s"} ago`;
  return dayMonthYear(iso);
}
