import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LANGUAGES, phrase } from "../../../../packages/core/src/draft/phrasebook.js";
import {
  customerAddress, customerKey, customerMailbox, customerName, customersHref, draftLanguage, historyHref, parseCustomerList, parseCustomerPage,
  senderSpelling, sinceLabel,
} from "./customers.js";

const MIGRATION_0044 = readFileSync(join(__dirname, "../../../../supabase/migrations/0044_customers_search.sql"), "utf8");

describe("customers — the sender rule (the database's, mirrored)", () => {
  /** The same table as supabase/tests/dash_customers_search.sql §1: [header, address, spelling, name]. */
  const SENDER_CASES: [string, string | null, string | null, string | null][] = [
    ["Jane Doe <Jane.Doe@Acme.example>", "jane.doe@acme.example", "Jane.Doe@Acme.example", "Jane Doe"],
    ["jane.doe@acme.example", "jane.doe@acme.example", "jane.doe@acme.example", null],
    ['"Doe, Jane" <JANE.DOE@ACME.EXAMPLE>', "jane.doe@acme.example", "JANE.DOE@ACME.EXAMPLE", "Doe, Jane"],
    ["  Jane   Doe   <  jane.doe@acme.example  >  ", "jane.doe@acme.example", "jane.doe@acme.example", "Jane Doe"],
    ["Jane Doe <jane.doe+quotes@acme.example>", "jane.doe+quotes@acme.example", "jane.doe+quotes@acme.example", "Jane Doe"],
    ["Zoë Müller <zoe@muller.example>", "zoe@muller.example", "zoe@muller.example", "Zoë Müller"],
    ["ZOË@MÜLLER.EXAMPLE", "zoË@mÜller.example", "ZOË@MÜLLER.EXAMPLE", null],
    ["zoë@müller.example", "zoë@müller.example", "zoë@müller.example", null],
    ["Mr. X <x@Sub.Domain.EXAMPLE>", "x@sub.domain.example", "x@Sub.Domain.EXAMPLE", "Mr. X"],
    ["Two <a@x.example> <b@y.example>", "b@y.example", "b@y.example", "Two <a@x.example>"],
    ["a@x.example <b@y.example> trailing>", null, null, null],
    ["not an address", null, null, null],
    ["Jane <jane@acme>", null, null, null],
    ["<>", null, null, null],
    ["", null, null, null],
  ];

  it("display names, case and surrounding space never split a customer; plus tags, non-ASCII case and bad headers never merge one", () => {
    for (const [raw, address, spelling, name] of SENDER_CASES) {
      expect(customerAddress(raw), raw).toBe(address);
      expect(senderSpelling(raw), raw).toBe(spelling);
      expect(customerName(raw), raw).toBe(name);
    }
    expect(customerAddress(null)).toBeNull();
    expect(customerName(null)).toBeNull();
  });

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

  it("the key: the first 32 hex of the address's SHA-256 — the database's keys, character for character", async () => {
    expect(await customerKey("jane.doe@acme.example")).toBe("7f0da4d2d19e78ed57e07f9f61e86546");
    expect(await customerKey("jane.doe+quotes@acme.example")).toBe("b6bb7468fc86fd8f6b232269d2b4c4c0");
    expect(await customerKey("zoe@muller.example")).toBe("260b8ce431ad7f81c07e50496e66ef2f");
    expect(await customerKey("zoë@müller.example")).toBe("c14558b13d303a3117ad53c6e9d8eab4");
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
