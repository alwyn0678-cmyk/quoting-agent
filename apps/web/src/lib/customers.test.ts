import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LANGUAGES, phrase } from "../../../../packages/core/src/draft/phrasebook.js";
import {
  customerAddress, customerAddressFromSendTo, customerKey, customerKeyFromSendTo, customerMailbox, customerName, customersHref, draftLanguage, historyHref,
  parseCustomerList, parseCustomerPage, PG_SPACE, senderSpelling, sinceLabel,
} from "./customers.js";

const MIGRATION_0044 = readFileSync(join(__dirname, "../../../../supabase/migrations/0044_customers_search.sql"), "utf8");

const PROOF = readFileSync(join(__dirname, "../../../../supabase/tests/dash_customers_search.sql"), "utf8");
/** A JSON document the SQL proof holds between $tag$ markers — ONE source for the database's proof and this test. */
const fromProof = <T,>(tag: string): T => JSON.parse(new RegExp(`\\$${tag}\\$\\n([\\s\\S]*?)\\n\\$${tag}\\$`).exec(PROOF)![1]!) as T;

interface SenderCase {
  raw?: string;
  pre?: string;
  rep?: string;
  times?: number;
  post?: string;
  address: string | null;
  spelling: string | null;
  name: string | null;
  key: string | null;
}
const CASES = fromProof<SenderCase[]>("cases").map((c) => {
  const header = c.raw ?? `${c.pre ?? ""}${(c.rep ?? "").repeat(c.times ?? 0)}${c.post ?? ""}`;
  // the proof writes a 320-octet address as "…(320 octets)" and its spelling as "same": the header, lowercased / as is
  const address = c.address?.endsWith("(320 octets)") ? header.replace(/[A-Z]/g, (x) => x.toLowerCase()) : c.address;
  const spelling = c.spelling === "same" ? header : c.spelling;
  return { header, address, spelling, name: c.name, key: c.key };
});
const short = (s: string) => (s.length > 40 ? `${s.slice(0, 20)}…(${s.length})` : JSON.stringify(s));

describe("customers — the sender rule: the database's case table, read from its proof", () => {
  it("the proof's table is the one case table (it holds the edge cases: U+FEFF, U+00A0, U+0085, U+001C, 320 octets)", () => {
    expect(CASES.length).toBeGreaterThanOrEqual(24);
    const headers = CASES.map((c) => c.header);
    expect(headers.some((h) => h.startsWith(String.fromCodePoint(0xfeff)))).toBe(true);
    expect(headers.some((h) => h.includes(String.fromCodePoint(0x1c)))).toBe(true);
    expect(CASES.some((c) => c.address !== null && new TextEncoder().encode(c.address).length === 320)).toBe(true);
  });

  it("the whitespace the parse trims and refuses is the database's \\s, exactly (the proof checks it on the database)", () => {
    expect([...PG_SPACE]).toEqual(fromProof<number[]>("spaces"));
  });

  it("every case: the address, how it was written, the display name and the key — as the database derives them", async () => {
    for (const c of CASES) {
      expect(customerAddress(c.header), short(c.header)).toBe(c.address);
      expect(senderSpelling(c.header), short(c.header)).toBe(c.spelling);
      expect(customerName(c.header), short(c.header)).toBe(c.name);
      expect(c.address === null ? null : await customerKey(c.address), short(c.header)).toBe(c.key);
    }
    expect(customerAddress(null)).toBeNull();
    expect(customerName(null)).toBeNull();
  });

  it("an address over 320 octets is no customer, counted in octets (a 107-character CJK address is 321)", () => {
    const cjk = (n: number) => `${"漢".repeat(n)}@x.example`;
    expect(customerAddress(cjk(103))).not.toBeNull(); // 309 + 10 octets
    expect(customerAddress(cjk(104))).toBeNull(); // 312 + 10 = 322
  });

  it("the review screen's link: the database's send_to, A–Z lowercased — a leading U+FEFF stays (JavaScript's trim would drop it)", async () => {
    const bom = String.fromCodePoint(0xfeff);
    const row = CASES.find((c) => c.header.startsWith(bom))!;
    expect(row.key).not.toBeNull();
    // what the database stores for this sender's request: send_to keeps the U+FEFF (not whitespace to Postgres)
    expect(customerAddressFromSendTo(`${bom}Jane.Doe@Acme.example`)).toBe(`${bom}jane.doe@acme.example`);
    expect(await customerKeyFromSendTo(`${bom}Jane.Doe@Acme.example`)).toBe(row.key);
    expect(`${bom}Jane.Doe@Acme.example`.trim()).toBe("Jane.Doe@Acme.example"); // the trap: JS trim removes it
    expect(await customerKeyFromSendTo(null)).toBeNull();
    expect(await customerKeyFromSendTo(`${"a".repeat(311)}@x.example`)).toBeNull();
  });
});

describe("customers — the rule beyond the table", () => {
  it("only the ASCII letters A–Z are lowercased (the same in the database whatever its collation)", () => {
    expect(customerAddress("ÅSA@ÖRESUND.EXAMPLE")).toBe("Åsa@Öresund.example");
    expect(customerAddress("İ@EXAMPLE.COM")).toBe("İ@example.com");
  });
  it("a display name is collapsed, unquoted and cut at 120 characters (code points, as the database counts them)", () => {
    expect(customerName('"  Doe,\n\tJane  " <j@d.example>')).toBe("Doe, Jane");
    const long = "😀".repeat(130);
    expect([...customerName(`${long} <j@d.example>`)!].length).toBe(120);
    expect(customerName(" <j@d.example>")).toBeNull();
  });
  it("the plus-addressed mailbox is a hint, never the identity", () => {
    expect(customerMailbox("jane.doe+quotes@acme.example")).toBe("jane.doe@acme.example");
    expect(customerMailbox("jane.doe@acme.example")).toBe("jane.doe@acme.example");
    expect(customerAddress("jane.doe+quotes@acme.example")).not.toBe(customerAddress("jane.doe@acme.example"));
  });
});

describe("customers — the reply language, from the drafted reply's subject", () => {
  it("the phrasebook's subject word per language is exactly the database's list (0044 draft_language)", () => {
    const sql = [...MIGRATION_0044.matchAll(/starts_with\(p_subject, '([^']+)'\) then '([a-z]{2})'/g)].map((m) => [m[2], m[1]]);
    const book = LANGUAGES.map((l) => [l, phrase(l, "subject", { route: "" })]);
    expect(sql).toEqual(book);
  });
  it("reads only a subject that starts with the word; anything else is no language", () => {
    expect(draftLanguage("Offerte NLVEN → DEFRA")).toBe("nl");
    expect(draftLanguage("报价 CNSHA → NLRTM")).toBe("zh");
    expect(draftLanguage("Re: Quotation CNSHA")).toBeNull();
    expect(draftLanguage("quotation CNSHA")).toBeNull();
    expect(draftLanguage(null)).toBeNull();
  });
});

const KEY = "7f0da4d2d19e78ed57e07f9f61e86546";
const summary = (over: Record<string, unknown> = {}) => ({
  key: KEY, address: "jane.doe@acme.example", domain: "acme.example", name: "Doe, Jane",
  first_at: "2026-11-19T12:00:00+00:00", last_at: "2026-11-27T12:00:00+00:00",
  requests: 3, quoted: 2, awaiting: 1, escalated: 1, other: 0,
  languages: [{ language: "en", n: 2 }], modes: [{ mode: "AIR", n: 1 }, { mode: "FCL", n: 1 }], lanes: [{ lane: "AMS → JFK", n: 1 }],
  ...over,
});

describe("customers — the payloads keep exactly the keys this page knows (fail closed)", () => {
  it("the list: an unknown key never reaches the page; a bad row is dropped, the page is kept", () => {
    const list = parseCustomerList({
      total: 2, unreadable: 1, offset: 0, limit: 50,
      items: [summary({ body: "BODYCANARY", buy: 987654 }), summary({ key: "not-a-key" })],
      tenant_id: "0e440000-0000-4000-8000-0000000000a1",
    })!;
    expect(list.items).toHaveLength(1);
    expect(JSON.stringify(list)).not.toMatch(/BODYCANARY|987654|tenant_id|body|buy/);
    expect(Object.keys(list.items[0]!).sort()).toEqual(
      ["address", "awaiting", "domain", "escalated", "first_at", "key", "languages", "lanes", "last_at", "modes", "name", "other", "quoted", "requests"].sort(),
    );
    expect(parseCustomerList({ total: -1, unreadable: 0, offset: 0, limit: 50, items: [] })).toBeNull();
    expect(parseCustomerList(null)).toBeNull();
  });

  it("the page: names, spellings, the plus-addressed mailbox and the history, with the quote's total only", () => {
    const page = parseCustomerPage({
      customer: { ...summary(), names: ["Doe, Jane", "Jane Doe"], spellings: ["JANE.DOE@ACME.EXAMPLE", "jane.doe@acme.example"] },
      related: [{ key: "b6bb7468fc86fd8f6b232269d2b4c4c0", address: "jane.doe+quotes@acme.example", requests: 1, last_at: "2026-11-28T12:00:00+00:00" }],
      history: {
        total: 2, offset: 0, limit: 50,
        items: [
          { id: "0c440000-0000-4000-8000-0000000000a2", subject: "Air AMS-JFK", received_at: "2026-11-24T12:00:00+00:00", status: "sent", reason: null, archived: false,
            flagged: false, mode: "AIR", lane: "AMS → JFK", language: "en", quote: { total_minor: "98050", currency: "USD", options: 1, valid_until: "2026-12-06", buy: "1" } },
          { id: "0c440000-0000-4000-8000-0000000000a3", subject: "<b>LCL</b>", received_at: "2026-11-27T12:00:00+00:00", status: "escalated",
            reason: "missing_required_field", archived: true, flagged: true, mode: "LCL", lane: "Ningbo → DEHAM", language: null, quote: null, margin: 0.2 },
          { id: "bad", subject: "x", received_at: "2026-11-27T12:00:00+00:00", status: "sent", reason: null, archived: false, flagged: false, mode: null, lane: null, language: null, quote: null },
        ],
      },
    })!;
    expect(page.customer.names).toEqual(["Doe, Jane", "Jane Doe"]);
    expect(page.related[0]!.address).toBe("jane.doe+quotes@acme.example");
    expect(page.history.items.map((i) => i.id.slice(-2))).toEqual(["a2", "a3"]);
    expect(page.history.items[0]!.quote).toEqual({ total_minor: "98050", currency: "USD", options: 1, valid_until: "2026-12-06" });
    expect(page.history.items[1]!.subject).toBe("<b>LCL</b>"); // text, rendered as text
    expect(JSON.stringify(page)).not.toMatch(/buy|margin/);
  });

  it("no customer the database lists is dropped: every case-table address parses (U+FEFF, 320 octets of é); 321 octets does not", () => {
    const listed = [...new Set(CASES.flatMap((c) => (c.address === null ? [] : [c.address])))];
    const items = listed.map((address, i) => summary({ address, key: i.toString(16).padStart(32, "0") }));
    const list = parseCustomerList({ total: items.length, unreadable: 0, offset: 0, limit: 50, items })!;
    expect(list.items.map((x) => x.address)).toEqual(listed);
    expect(listed.some((a) => a.startsWith(String.fromCodePoint(0xfeff)))).toBe(true);
    const over = parseCustomerList({ total: 1, unreadable: 0, offset: 0, limit: 50, items: [summary({ address: `${"é".repeat(156)}@x.example` })] })!;
    expect(over.items).toEqual([]);
  });

  it("a malformed total or currency drops that history row, never the page", () => {
    const page = parseCustomerPage({
      customer: { ...summary(), names: [], spellings: [] }, related: [],
      history: { total: 1, offset: 0, limit: 50, items: [
        { id: "0c440000-0000-4000-8000-0000000000a2", subject: null, received_at: "2026-11-24T12:00:00+00:00", status: "sent", reason: null, archived: false,
          flagged: false, mode: null, lane: null, language: null, quote: { total_minor: "1.5", currency: "USD", options: 1, valid_until: "2026-12-06" } },
      ] },
    })!;
    expect(page.history.items).toEqual([]);
  });
});

describe("customers — links and time", () => {
  it("a history row opens the review screen it is on: the inbox, or the archive when archived", () => {
    expect(historyHref({ id: "0c440000-0000-4000-8000-0000000000a2", archived: false })).toBe("/inbox?sel=0c440000-0000-4000-8000-0000000000a2");
    expect(historyHref({ id: "0c440000-0000-4000-8000-0000000000a3", archived: true })).toBe("/archive?sel=0c440000-0000-4000-8000-0000000000a3");
  });
  it("list pages: the first has no query; a page past the end is never linked", () => {
    expect(customersHref(0)).toBe("/customers");
    expect(customersHref(2)).toBe("/customers?page=3");
  });
  it("last contact reads in words, from the stored time", () => {
    const now = new Date("2026-11-29T12:00:00Z");
    expect(sinceLabel("2026-11-29T11:59:30Z", now)).toBe("just now");
    expect(sinceLabel("2026-11-29T11:15:00Z", now)).toBe("45 min ago");
    expect(sinceLabel("2026-11-29T07:00:00Z", now)).toBe("5 h ago");
    expect(sinceLabel("2026-11-27T12:00:00Z", now)).toBe("2 days ago");
    expect(sinceLabel("2026-10-01T12:00:00Z", now)).toBe("1 Oct 2026");
  });
});
