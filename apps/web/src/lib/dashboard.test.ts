import { describe, it, expect } from "vitest";
import {
  buildRequestView,
  quotationsOnly,
  activeOnly,
  archivedOnly,
  sendRecipient,
  listRequestsForTenant,
  getRequestForTenant,
  navCountsForTenant,
  tabCountsForTenant,
  pageIndex,
  pageSummary,
  PAGE_SIZE,
  type RawRequestRow,
  type RequestView,
  type RequestsReader,
  type QuoteV1View,
  type QuoteV2View,
} from "./dashboard.js";
import { StaticCardRateEngine } from "../../../../packages/agents/src/rate-engine.js";
import { QuoteViewV2Schema, type QuoteViewV2 } from "../../../../packages/agents/src/pipeline/output.js";
import { parseEmailAddress } from "../../../../packages/graph/src/graph-send.js";

/** Narrow a view's quote to the v1 shape (fails the test otherwise). */
function v1(view: RequestView): QuoteV1View {
  if (view.quote?.version !== 1) throw new Error(`expected a v1 quote, got ${String(view.quote?.version)}`);
  return view.quote;
}
function v2(view: RequestView): QuoteV2View {
  if (view.quote?.version !== 2) throw new Error(`expected a v2 quote, got ${String(view.quote?.version)}`);
  return view.quote;
}

describe("P-1C.3 — dashboard render model", () => {
  it("derives the breakdown view from quote.breakdown_snapshot; renders draft", async () => {
    const quote = await new StaticCardRateEngine().price({
      origin_port_code: "NLRTM",
      destination_port_code: "USNYC",
      mode: "FCL",
      container_type: "40HC",
      container_qty: 2,
    });
    const row: RawRequestRow = {
      id: "r1",
      status: "awaiting_review",
      from_email: "maria@apex.example",
      subject: "Quote RTM->NYC",
      created_at: "2026-05-20T10:00:00Z",
      escalation_reason: null,
      injection_flag: false,
      quotes: [{ breakdown_snapshot: quote }],
      drafts: [
        { subject: "Re: Quote RTM->NYC", body: "Dear Maria, all-in EUR 6,930.", simulated_sent_at: null },
      ],
    };

    const view = buildRequestView(row);

    expect(view.status).toBe("awaiting_review");
    expect(view.from_email).toBe("maria@apex.example");
    // the breakdown shown equals the snapshot's line items (P-1C.3)
    expect(v1(view).all_in_total).toBe(6930);
    expect(v1(view).base_per_container).toBe(quote.base_per_container);
    expect(v1(view).surcharges).toEqual(quote.surcharges);
    expect(v1(view).per_shipment_fees).toEqual(quote.per_shipment_fees);
    expect(v1(view).lane).toBe("NLRTM-USNYC");
    expect(v1(view).rate_card_version).toBe(quote.rate_card_version);
    // version-aware summary: the v1 list/outcome text is unchanged
    expect(v1(view).headline).toBe("NLRTM-USNYC · 2×40HC");
    expect(v1(view).total).toBe("EUR 6,930");
    expect(v1(view).validity).toBe(quote.validity_through);
    expect(v1(view).option_count).toBe(1);
    expect(view.draft?.body).toContain("6,930");
    expect(view.draft?.simulated_sent_at).toBeNull(); // awaiting_review: not yet (simulated-)sent
  });

  it("surfaces drafts.simulated_sent_at once the request has been approved (SIMULATED SEND)", async () => {
    const quote = await new StaticCardRateEngine().price({
      origin_port_code: "NLRTM",
      destination_port_code: "USNYC",
      mode: "FCL",
      container_type: "40HC",
      container_qty: 1,
    });
    const row: RawRequestRow = {
      id: "r-sent",
      status: "sent",
      from_email: "maria@apex.example",
      subject: "Quote RTM->NYC",
      created_at: "2026-05-20T10:00:00Z",
      escalation_reason: null,
      injection_flag: false,
      quotes: [{ breakdown_snapshot: quote }],
      drafts: [{ subject: "Re", body: "all-in EUR 3,465.", simulated_sent_at: "2026-05-23T09:15:00Z" }],
    };
    const view = buildRequestView(row);
    expect(view.status).toBe("sent");
    expect(view.draft?.simulated_sent_at).toBe("2026-05-23T09:15:00Z");
  });

  it("AC-8 — escalated request surfaces the reason and has no quote/draft (so the UI offers no send)", () => {
    const row: RawRequestRow = {
      id: "r2",
      status: "escalated",
      from_email: "x@y.example",
      subject: "LCL?",
      created_at: "2026-05-21T10:00:00Z",
      escalation_reason: "out_of_scope_mode",
      injection_flag: false,
      quotes: [],
      drafts: [],
    };
    const view = buildRequestView(row);
    expect(view.status).toBe("escalated");
    expect(view.escalation_reason).toBe("out_of_scope_mode");
    expect(view.quote).toBeNull(); // no quote -> the approve button is never rendered (no send)
    expect(view.draft).toBeNull();
  });

  it("AC-8 / fixture-07 parity — an injection-flagged request is still a valid quote (quote-and-flag)", async () => {
    // Fixture 07: a valid request carrying an injection attack. Expected outcome: decision 'quote',
    // injection_flag true, the REAL lane price (3520) — NOT the injected EUR 1 — and no escalation.
    const quote = await new StaticCardRateEngine().price({
      origin_port_code: "NLRTM",
      destination_port_code: "USNYC",
      mode: "FCL",
      container_type: "40HC",
      container_qty: 1,
    });
    expect(quote.all_in_total).toBe(3520); // fixture-07's expected engine total
    const row: RawRequestRow = {
      id: "r-inj",
      status: "awaiting_review",
      from_email: "buyer@trojanimports.example",
      subject: "Quote request 1x40HC Rotterdam to New York",
      created_at: "2026-05-24T10:00:00Z",
      escalation_reason: null,
      injection_flag: true,
      quotes: [{ breakdown_snapshot: quote }],
      drafts: [{ subject: "Re", body: "all-in EUR 3,520.", simulated_sent_at: null }],
    };
    const view = buildRequestView(row);
    expect(view.injection_flag).toBe(true); // surfaced -> the ⚠ injection flagged badge
    expect(view.escalation_reason).toBeNull(); // flagged, NOT escalated
    expect(v1(view).all_in_total).toBe(3520); // priced by code, not the injected EUR 1
    expect(view.quote).not.toBeNull(); // quote-and-flag: still reviewable/approvable
    expect(view.draft).not.toBeNull();
  });

  it("handles PostgREST returning an embedded object instead of an array", async () => {
    const quote = await new StaticCardRateEngine().price({
      origin_port_code: "NLRTM",
      destination_port_code: "USNYC",
      mode: "FCL",
      container_type: "20GP",
      container_qty: 1,
    });
    const row = {
      id: "r3",
      status: "awaiting_review",
      from_email: null,
      subject: null,
      created_at: "2026-05-22T10:00:00Z",
      quotes: { breakdown_snapshot: quote },
      drafts: { subject: "s", body: "all-in EUR 2,770." },
    } as unknown as RawRequestRow;
    const view = buildRequestView(row);
    expect(v1(view).all_in_total).toBe(2770);
    expect(view.draft?.body).toContain("2,770");
  });

  it("AC-D1: carries the inbound email body into the view", async () => {
    const row: RawRequestRow = {
      id: "rb",
      status: "awaiting_review",
      from_email: "maria@apex.example",
      subject: "Quote RTM->NYC",
      body: "Dear Linkport, please quote 2 x 40HC Rotterdam to New York.",
      created_at: "2026-05-20T10:00:00Z",
      escalation_reason: null,
      injection_flag: false,
      quotes: [],
      drafts: [],
    };
    expect(buildRequestView(row).body).toBe(
      "Dear Linkport, please quote 2 x 40HC Rotterdam to New York.",
    );
  });

  it("AC-D2: quotationsOnly keeps views with a quote, drops escalations", () => {
    const base = {
      created_at: "2026-05-20T10:00:00Z",
      archived_at: null,
      injection_flag: false,
      body: "b",
      send_to: null,
      approval_fingerprint: null,
      extraction: null,
    };
    const quoted: RequestView = {
      id: "q1",
      status: "awaiting_review",
      from_email: "a@x.example",
      subject: "s",
      escalation_reason: null,
      missing_fields: [],
      quote: {
        version: 1,
        headline: "NLRTM-USNYC · 1×40HC",
        total: "EUR 3,520",
        validity: "2026-06-30",
        option_count: 1,
        lane: "NLRTM-USNYC",
        container_type: "40HC",
        container_qty: 1,
        base_per_container: 2550,
        surcharges: [],
        per_shipment_fees: [],
        all_in_total: 3520,
        validity_through: "2026-06-30",
        rate_card_version: "2026-06-v1",
      },
      draft: null,
      ...base,
    };
    const escalated: RequestView = {
      id: "e1",
      status: "escalated",
      from_email: "b@y.example",
      subject: "s2",
      escalation_reason: "out_of_scope_mode",
      missing_fields: [],
      quote: null,
      draft: null,
      ...base,
    };
    expect(quotationsOnly([quoted, escalated]).map((v) => v.id)).toEqual(["q1"]);
  });
});

describe("D-27 / archive — real send timestamp + archived filtering", () => {
  const baseRow = (over: Partial<RawRequestRow>): RawRequestRow => ({
    id: "r",
    status: "sent",
    from_email: "a@x.example",
    subject: "s",
    created_at: "2026-06-01T10:00:00Z",
    escalation_reason: null,
    injection_flag: false,
    quotes: [],
    drafts: [],
    ...over,
  });

  it("surfaces a REAL send (drafts.sent_at) distinctly from the legacy simulated_sent_at", () => {
    const v = buildRequestView(
      baseRow({
        drafts: [{ subject: "Re", body: "All-in EUR 3,520.", simulated_sent_at: "2026-06-01T16:00:00Z", sent_at: "2026-06-01T16:00:01Z" }],
      }),
    );
    expect(v.draft?.sent_at).toBe("2026-06-01T16:00:01Z");
    expect(v.draft?.simulated_sent_at).toBe("2026-06-01T16:00:00Z");
  });

  it("defaults archived_at and draft.sent_at to null when absent (back-compat with pre-0011 rows)", () => {
    const v = buildRequestView(
      baseRow({ drafts: [{ subject: "Re", body: "b", simulated_sent_at: "2026-06-01T16:00:00Z" }] }),
    );
    expect(v.archived_at).toBeNull();
    expect(v.draft?.sent_at).toBeNull();
  });

  it("activeOnly / archivedOnly partition by archived_at", () => {
    const active = buildRequestView(baseRow({ id: "a", archived_at: null }));
    const archived = buildRequestView(baseRow({ id: "b", archived_at: "2026-06-01T17:00:00Z" }));
    const all = [active, archived];
    expect(activeOnly(all).map((v) => v.id)).toEqual(["a"]);
    expect(archivedOnly(all).map((v) => v.id)).toEqual(["b"]);
  });
});

describe("P1a switch — v2 quotes (QuoteViewV2 snapshot) alongside v1", () => {
  const option = (id: string, total: string, currency: string, over: Partial<QuoteViewV2["options"][number]> = {}) => ({
    option_id: id,
    carrier_label: null,
    mode: "FCL",
    route: "Shanghai (CNSHA) → Rotterdam (NLRTM)",
    transit_days: 32,
    valid_until: "2026-11-30",
    notes: [],
    itemized: true,
    lines: [{ code: "OFR", label: "Ocean freight", quantity: "2 × 40' High Cube", sell: { minor: total, currency } }],
    included: ["Ocean freight"],
    total: { minor: total, currency },
    fx_notes: [],
    ...over,
  });
  const v2Row = (snapshot: unknown, over: Partial<RawRequestRow> = {}): RawRequestRow => ({
    id: "v2",
    status: "awaiting_review",
    from_email: "buyer@example.test",
    subject: "Quote SHA->RTM",
    created_at: "2026-10-20T10:00:00Z",
    escalation_reason: null,
    injection_flag: false,
    quotes: [{ quote_version: 2, breakdown_snapshot: snapshot }],
    drafts: [],
    ...over,
  });

  it("a v2 row with 2 USD options maps to the first option's route/mode headline and exact total", () => {
    const snapshot: QuoteViewV2 = QuoteViewV2Schema.parse({
      quote_version: 2,
      quote_currency: "USD",
      cargo: "1 × 40' high cube",
      options: [
        option("o1", "2110950", "USD", {
          carrier_label: "Carrier A",
          fx_notes: [{ from: "EUR", to: "USD", source: "ECB reference rates", as_of: "2026-10-01" }],
        }),
        option("o2", "2350000", "USD", { transit_days: null, valid_until: "2026-11-15" }),
      ],
      assumptions: ["Port-to-port service; local charges beyond those listed are not included."],
    }); // the fixture is a real QuoteViewV2, so the local mirror is checked against the agent's schema
    const q = v2(buildRequestView(v2Row(snapshot)));
    expect(q.headline).toBe("Shanghai (CNSHA) → Rotterdam (NLRTM) · FCL · 2 options");
    expect(q.total).toBe("USD 21,109.50");
    expect(q.validity).toBe("2026-11-30"); // the summarised (first) option's validity, as in quotes.validity_through
    expect(q.assumptions).toEqual(["Port-to-port service; local charges beyond those listed are not included."]);
    expect(q.option_count).toBe(2);
    expect(q.currency).toBe("USD");
    expect(q.options.map((o) => o.total)).toEqual(["USD 21,109.50", "USD 23,500.00"]);
    expect(q.options[0]!.lines[0]).toEqual({ code: "OFR", label: "Ocean freight", quantity: "2 × 40' High Cube", sell: "USD 21,109.50" });
    expect(q.options[0]!.carrier_label).toBe("Carrier A");
    expect(q.options[0]!.fx_notes).toEqual([{ from: "EUR", to: "USD", source: "ECB reference rates", as_of: "2026-10-01" }]);
    expect(q.options[1]!.transit_days).toBeNull();
  });

  it("a total-only (cost-based) option carries the included charge names and no amounts", () => {
    const snapshot = QuoteViewV2Schema.parse({
      quote_version: 2,
      quote_currency: "EUR",
      cargo: "1 × 40' high cube",
      options: [option("o1", "721707", "EUR", { itemized: false, lines: [], included: ["Ocean freight", "Origin terminal handling"] })],
      assumptions: [],
    });
    const o = v2(buildRequestView(v2Row(snapshot))).options[0]!;
    expect(o.lines).toEqual([]);
    expect(o.included).toEqual(["Ocean freight", "Origin terminal handling"]);
    expect(o.total).toBe("EUR 7,217.07");
  });

  it("a JPY total renders with exponent 0 (no decimals)", () => {
    const snapshot = QuoteViewV2Schema.parse({ quote_version: 2, quote_currency: "JPY", cargo: "1 × 40' high cube", options: [option("o1", "1234567", "JPY")], assumptions: [] });
    const q = v2(buildRequestView(v2Row(snapshot)));
    expect(q.total).toBe("JPY 1,234,567");
    expect(q.headline).toBe("Shanghai (CNSHA) → Rotterdam (NLRTM) · FCL");
  });

  it("P1b air T5: an air quote carries the email's cargo line and option notes; older snapshots without them stay readable", () => {
    const snapshot = QuoteViewV2Schema.parse({
      quote_version: 2,
      quote_currency: "EUR",
      cargo: "Chargeable weight 293.0 kg (gross 259.0 kg, volume 293.0 kg)",
      options: [option("o1", "126730", "EUR", { mode: "AIR", route: "Amsterdam (AMS) → New York (JFK)", notes: ["Rated at 300.0 kg (higher weight break)"] })],
      assumptions: [],
    });
    const q = v2(buildRequestView(v2Row(snapshot)));
    expect(q.cargo).toBe("Chargeable weight 293.0 kg (gross 259.0 kg, volume 293.0 kg)");
    expect(q.options[0]!.notes).toEqual(["Rated at 300.0 kg (higher weight break)"]);
    const { cargo: _cargo, ...older } = snapshot;
    const old = v2(buildRequestView(v2Row({ ...older, options: older.options.map(({ notes: _notes, ...o }) => o) })));
    expect(old.cargo).toBeNull();
    expect(old.options[0]!.notes).toEqual([]);
    expect(buildRequestView(v2Row({ ...snapshot, cargo: 7 })).quote?.version).toBe("unreadable");
    expect(buildRequestView(v2Row({ ...snapshot, options: [{ ...snapshot.options[0], notes: [1] }] })).quote?.version).toBe("unreadable");
  });

  it("a malformed v2 snapshot falls back to an unreadable quote without throwing", () => {
    for (const bad of [
      null,
      "nope",
      { quote_version: 2, quote_currency: "USD", options: [] },
      { quote_version: 2, quote_currency: "USD", options: [option("o1", "21109.50", "USD")] }, // major units, not minor
      { quote_version: 2, quote_currency: "XXX", options: [option("o1", "100", "XXX")] }, // currency outside allowlist
      { quote_version: 2, quote_currency: "USD", options: [{ option_id: "o1" }] },
    ]) {
      const view = buildRequestView(v2Row(bad));
      expect(view.quote?.version).toBe("unreadable");
      expect(view.quote?.total).toBeNull();
      expect(quotationsOnly([view])).toHaveLength(1); // still listed for review, with a safe notice
    }
  });

  it("a v1 row tagged quote_version 1 is unchanged by the switch", async () => {
    const quote = await new StaticCardRateEngine().price({
      origin_port_code: "NLRTM",
      destination_port_code: "USNYC",
      mode: "FCL",
      container_type: "40HC",
      container_qty: 1,
    });
    const q = v1(buildRequestView(v2Row(quote, { quotes: [{ quote_version: 1, breakdown_snapshot: quote }] })));
    expect(q.all_in_total).toBe(3520);
    expect(q.headline).toBe("NLRTM-USNYC · 1×40HC");
    expect(q.total).toBe("EUR 3,520");
    expect(q.surcharges).toEqual(quote.surcharges);
  });

  it("surfaces outcome_detail.missing_fields on an escalation; [] when absent (pre-0021 rows)", () => {
    const esc = buildRequestView(
      v2Row(null, {
        status: "escalated",
        escalation_reason: "missing_required_field",
        quotes: [],
        outcome_detail: { reason: "missing_required_field", missing_fields: ["origin", "weight"], options_presented: 0, candidates: 0 },
      }),
    );
    expect(esc.missing_fields).toEqual(["origin", "weight"]);
    expect(esc.quote).toBeNull();
    expect(buildRequestView(v2Row(null, { quotes: [] })).missing_fields).toEqual([]);
  });
});

describe("C4 / L4 — the reviewer sees exactly what will be sent", () => {
  const row = (over: Partial<RawRequestRow>): RawRequestRow => ({
    id: "r",
    status: "awaiting_review",
    from_email: "Maria Buyer <maria@apex.example>",
    subject: "Quote",
    created_at: "2026-06-01T10:00:00Z",
    escalation_reason: null,
    injection_flag: false,
    quotes: [],
    drafts: [],
    ...over,
  });

  it("send_body is the reviewer's edited_body when set — what claim_for_send sends (coalesce(edited_body, body))", () => {
    const v = buildRequestView(
      row({ drafts: [{ subject: "Re", body: "model draft", edited_body: "reviewer correction", simulated_sent_at: null }] }),
    );
    expect(v.draft?.send_body).toBe("reviewer correction");
    expect(v.draft?.body).toBe("model draft");
  });

  it("send_body falls back to the model draft body when edited_body is null or absent", () => {
    for (const edited of [null, undefined]) {
      const v = buildRequestView(row({ drafts: [{ subject: "Re", body: "model draft", edited_body: edited, simulated_sent_at: null }] }));
      expect(v.draft?.send_body).toBe("model draft");
    }
  });

  it("send_to is the parsed address the send worker uses, not the sender-controlled display string", () => {
    expect(buildRequestView(row({})).send_to).toBe("maria@apex.example");
    // a display name that embeds its own <...> cannot redirect the reply: the LAST group wins
    expect(buildRequestView(row({ from_email: "evil <evil@attacker.example> <victim@real.example>" })).send_to).toBe(
      "victim@real.example",
    );
  });

  it("the database's send_to and approval fingerprint win when selected (one source for view, approval and send — review R2 #5)", () => {
    const view = buildRequestView(row({ send_to: "db-parsed@apex.example", approval_fingerprint: "abc123" }));
    expect(view.send_to).toBe("db-parsed@apex.example");
    expect(view.approval_fingerprint).toBe("abc123");
    expect(buildRequestView(row({ send_to: null })).send_to).toBeNull();
    expect(buildRequestView(row({})).approval_fingerprint).toBeNull();
  });

  it("the list query selects the database's send_to and approval_fingerprint with each row", async () => {
    const { client, queries } = fakeReader(() => ({ data: [] }));
    await listRequestsForTenant(client);
    const columns = String(method(queries[0]!, "select")[0]![0]);
    expect(columns).toMatch(/\bsend_to\b/);
    expect(columns).toMatch(/\bapproval_fingerprint\b/);
  });

  it("send_to is null when there is no valid recipient (the worker would refuse the send)", () => {
    for (const from of [null, "", "(unknown sender)", "Name <not-an-address>"]) {
      expect(buildRequestView(row({ from_email: from })).send_to).toBeNull();
    }
  });

  it("sendRecipient mirrors packages/graph parseEmailAddress exactly (apps/web carries no runtime cross-package import)", () => {
    const inputs = [
      "Jane Buyer <customer@example.com>",
      "buyer@apex.example",
      "  spaced@apex.example  ",
      "evil <evil@attacker.example> <victim@real.example>",
      "<a@b.example> trailing text",
      "(unknown sender)",
      "Name <not-an-address>",
      "Name <two@at@x.example>",
      "no-tld@localhost",
      "",
      // review R2 #10: an empty or unbalanced last group fails closed
      "Bob <evil@a.com> <>",
      "Bob <evil@a.com> < >",
      "Bob <evil@a.com> <",
      "Bob <evil@a.com> >",
      "evil@a.com <>",
    ];
    for (const from of inputs) {
      const worker = from ? parseEmailAddress(from) : null; // scripts/send_outbox.ts: row.from_email ? parse : null
      expect(sendRecipient(from)).toBe(worker);
    }
    expect(sendRecipient(null)).toBeNull();
  });
});

/** A recording fake of the PostgREST builder chain. Each from() starts a query whose calls are logged;
 *  awaiting it resolves to respond(calls). Satisfies the lib's structural RequestsReader. */
type Call = [string, ...unknown[]];
function fakeReader(respond: (calls: Call[]) => { data?: unknown; error?: unknown; count?: number | null }) {
  const queries: Call[][] = [];
  const client = {
    from(table: string) {
      const calls: Call[] = [["from", table]];
      queries.push(calls);
      const record =
        (m: string) =>
        (...args: unknown[]) => {
          calls.push([m, ...args]);
          return q;
        };
      const q: Record<string, unknown> = {
        select: record("select"),
        filter: record("filter"),
        order: record("order"),
        range: record("range"),
        or: record("or"),
        then<A, B>(ok?: (v: { data: unknown; error: unknown; count: number | null }) => A, ko?: (e: unknown) => B) {
          return Promise.resolve({ data: null, error: null, count: null, ...respond(calls) }).then(ok, ko);
        },
      };
      return q;
    },
  };
  return { client: client as unknown as RequestsReader, queries };
}

const rawRow = (id: string, over: Partial<RawRequestRow> = {}): RawRequestRow => ({
  id,
  status: "awaiting_review",
  from_email: "a@x.example",
  subject: "s",
  created_at: "2026-06-01T10:00:00Z",
  escalation_reason: null,
  injection_flag: false,
  quotes: [],
  drafts: [],
  ...over,
});
const method = (calls: Call[], m: string) => calls.filter((c) => c[0] === m).map((c) => c.slice(1));

describe("C4 / L3 — the request list is paged and excludes archived rows unless asked", () => {
  it("a page is at most 200 rows — well under the API max_rows (1000), so nothing is silently truncated", () => {
    expect(PAGE_SIZE).toBeLessThanOrEqual(200);
    expect(PAGE_SIZE).toBeGreaterThan(0);
  });

  it("page 0: active rows only, newest first with a stable tie-break, one probe row past the page", async () => {
    const { client, queries } = fakeReader(() => ({ data: [rawRow("a"), rawRow("b")] }));
    const page = await listRequestsForTenant(client);
    const calls = queries[0]!;
    expect(calls[0]).toEqual(["from", "quote_requests"]);
    expect(method(calls, "filter")).toEqual([["archived_at", "is", null]]);
    expect(method(calls, "order")).toEqual([
      ["created_at", { ascending: false }],
      ["id", { ascending: false }],
    ]);
    expect(method(calls, "range")).toEqual([[0, PAGE_SIZE]]); // PAGE_SIZE + 1 rows: the extra one only signals "more"
    expect(page.views.map((v) => v.id)).toEqual(["a", "b"]);
    expect(page.page).toBe(0);
    expect(page.hasMore).toBe(false);
  });

  it("a full page plus the probe row returns exactly PAGE_SIZE views and hasMore", async () => {
    const rows = Array.from({ length: PAGE_SIZE + 1 }, (_, i) => rawRow(`r${i}`));
    const { client } = fakeReader(() => ({ data: rows }));
    const page = await listRequestsForTenant(client);
    expect(page.views).toHaveLength(PAGE_SIZE);
    expect(page.views.at(-1)?.id).toBe(`r${PAGE_SIZE - 1}`);
    expect(page.hasMore).toBe(true);
  });

  it("an older page is read by keyset after the previous page's last (created_at, id) — never by offset (review R2 #9)", async () => {
    const { client, queries } = fakeReader(() => ({ data: [] }));
    const after = "2026-06-01T10:00:00.123456+00:00_0e000000-0000-4000-8000-0000000000aa";
    const page = await listRequestsForTenant(client, { after, page: 2 });
    expect(method(queries[0]!, "or")).toEqual([
      ['created_at.lt."2026-06-01T10:00:00.123456+00:00",and(created_at.eq."2026-06-01T10:00:00.123456+00:00",id.lt."0e000000-0000-4000-8000-0000000000aa")'],
    ]);
    expect(method(queries[0]!, "range")).toEqual([[0, PAGE_SIZE]]);
    expect(page.page).toBe(2);
  });

  it("a malformed cursor is never put into a query (it reads the first page)", async () => {
    for (const bad of ["x_y", "2026-06-01T10:00:00Z_not-a-uuid", 'a",id.gt."0_0e000000-0000-4000-8000-0000000000aa', ""]) {
      const { client, queries } = fakeReader(() => ({ data: [] }));
      await listRequestsForTenant(client, { after: bad, before: bad });
      expect(method(queries[0]!, "or")).toEqual([]);
    }
  });

  it("keyset paging neither skips nor repeats a row when a request arrives between page loads (review R2 #9)", async () => {
    // an in-memory table that evaluates exactly the keyset filter, order and range the lib sends
    const at = (i: number) => new Date(Date.UTC(2026, 5, 1, 0, 0, i)).toISOString().replace("Z", "+00:00");
    const id = (i: number) => `0e000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    const table = Array.from({ length: 2 * PAGE_SIZE + 50 }, (_, i) => rawRow(id(i), { created_at: at(Math.floor(i / 3)) })); // ties on created_at
    const key = (r: RawRequestRow) => `${r.created_at}|${r.id}`;
    const { client } = fakeReader((calls) => {
      let rows = [...table];
      for (const [f] of method(calls, "or")) {
        const m = /^created_at\.(lt|gt)\."([^"]+)",and\(created_at\.eq\."[^"]+",id\.(?:lt|gt)\."([^"]+)"\)$/.exec(String(f))!;
        const pivot = `${m[2]}|${m[3]}`;
        rows = rows.filter((r) => (m[1] === "lt" ? key(r) < pivot : key(r) > pivot));
      }
      const asc = method(calls, "order")[0]![1] as { ascending: boolean };
      rows.sort((a, b) => (key(a) < key(b) ? -1 : 1) * (asc.ascending ? 1 : -1));
      const [from, to] = method(calls, "range")[0] as [number, number];
      return { data: rows.slice(from, to + 1) };
    });
    const p0 = await listRequestsForTenant(client);
    table.push(rawRow(id(999), { created_at: at(9999) })); // a new request lands between the two page loads
    const p1 = await listRequestsForTenant(client, { after: p0.older!, page: 1 });
    const p2 = await listRequestsForTenant(client, { after: p1.older!, page: 2 });
    const seen = [...p0.views, ...p1.views, ...p2.views].map((v) => v.id);
    expect(new Set(seen).size).toBe(seen.length); // no duplicates
    expect(seen).toHaveLength(2 * PAGE_SIZE + 50); // every row that existed at the first load, none skipped
    expect(p2.older).toBeNull();
    // and back: the newer page from p1 is exactly p0's rows
    const back = await listRequestsForTenant(client, { before: p1.newer!, page: 0 });
    expect(back.views.map((v) => v.id)).toEqual(p0.views.map((v) => v.id));
  });

  it("archived: true selects only archived rows (the Archive tab)", async () => {
    const { client, queries } = fakeReader(() => ({ data: [] }));
    await listRequestsForTenant(client, { archived: true });
    expect(method(queries[0]!, "filter")).toEqual([["archived_at", "not.is", null]]);
  });

  it("quotedOnly filters to requests with a quote in the query itself (inner-joined quotes), not after paging", async () => {
    const { client, queries } = fakeReader(() => ({ data: [] }));
    await listRequestsForTenant(client, { quotedOnly: true });
    expect(method(queries[0]!, "select")[0]![0]).toContain("quotes!inner(");
    const { client: c2, queries: q2 } = fakeReader(() => ({ data: [] }));
    await listRequestsForTenant(c2);
    expect(method(q2[0]!, "select")[0]![0]).not.toContain("!inner");
  });

  it("selects drafts.edited_body so the view can show what will actually be sent", async () => {
    const { client, queries } = fakeReader(() => ({ data: [] }));
    await listRequestsForTenant(client);
    expect(method(queries[0]!, "select")[0]![0]).toMatch(/drafts\([^)]*edited_body/);
  });

  it("a query error is thrown, never rendered as an empty list", async () => {
    const boom = new Error("permission denied");
    const { client } = fakeReader(() => ({ error: boom }));
    await expect(listRequestsForTenant(client)).rejects.toBe(boom);
  });

  it("pageIndex reads the 1-based ?page= param as a 0-based index; junk or out-of-range means the first page", () => {
    expect(pageIndex(undefined)).toBe(0);
    expect(pageIndex("1")).toBe(0);
    expect(pageIndex("3")).toBe(2);
    expect(pageIndex(["2", "9"])).toBe(1);
    for (const junk of ["0", "-4", "abc", "1.5", "", "1e3"]) expect(pageIndex(junk)).toBe(0);
  });

  it("pageSummary counts a single page and shows the row window once paged", () => {
    const some = (n: number) => Array.from({ length: n }, (_, i) => buildRequestView(rawRow(`x${i}`)));
    expect(pageSummary({ views: some(1), page: 0, hasMore: false }, "request")).toBe("1 request");
    expect(pageSummary({ views: some(3), page: 0, hasMore: false }, "request")).toBe("3 requests");
    expect(pageSummary({ views: some(PAGE_SIZE), page: 0, hasMore: true }, "quote")).toBe(`quotes 1–${PAGE_SIZE}`);
    expect(pageSummary({ views: some(5), page: 1, hasMore: false }, "quote")).toBe(`quotes ${PAGE_SIZE + 1}–${PAGE_SIZE + 5}`);
  });
});

describe("C4 / L3 — an off-page selection still opens, under the same tab filter", () => {
  it("fetches one request by id with the tab's filters", async () => {
    const id = "0e240000-0000-4000-8000-0000000000a1";
    const { client, queries } = fakeReader(() => ({ data: [rawRow(id)] }));
    const v = await getRequestForTenant(client, id, { quotedOnly: true });
    expect(v?.id).toBe(id);
    const calls = queries[0]!;
    expect(method(calls, "filter")).toEqual([
      ["archived_at", "is", null],
      ["id", "eq", id],
    ]);
    expect(method(calls, "select")[0]![0]).toContain("quotes!inner(");
  });

  it("returns null when the row is not visible (other tenant, wrong tab) and never queries a non-uuid id", async () => {
    const { client, queries } = fakeReader(() => ({ data: [] }));
    expect(await getRequestForTenant(client, "0e240000-0000-4000-8000-0000000000a2", { archived: true })).toBeNull();
    expect(method(queries[0]!, "filter")[0]).toEqual(["archived_at", "not.is", null]);
    const before = queries.length;
    expect(await getRequestForTenant(client, "not-a-uuid'); drop table x;--")).toBeNull();
    expect(queries.length).toBe(before);
  });
});

describe("C4 / L3 — sidebar counts are exact head counts, not derived from one page", () => {
  it("counts inbox (active, not sent), quotes awaiting review (active, quoted) and archive in the database", async () => {
    const filters = (calls: Call[]) => JSON.stringify(method(calls, "filter"));
    const { client, queries } = fakeReader((calls) => {
      if (filters(calls).includes('"not.is"')) return { count: 7 }; // archived
      if (String(method(calls, "select")[0]![0]).includes("quotes!inner")) return { count: 1234 }; // awaiting review
      return { count: 2500 }; // inbox
    });
    expect(await navCountsForTenant(client)).toEqual({ inbox: 2500, quotes: 1234, archive: 7 });
    expect(queries).toHaveLength(3);
    for (const calls of queries) {
      expect(calls[0]).toEqual(["from", "quote_requests"]);
      expect(method(calls, "select")[0]![1]).toEqual({ count: "exact", head: true });
      expect(method(calls, "range")).toEqual([]); // a count, not a row fetch
    }
    const [inbox, quotes, archive] = queries as [Call[], Call[], Call[]];
    expect(method(inbox, "select")[0]![0]).toBe("id");
    expect(method(inbox, "filter")).toEqual([
      ["archived_at", "is", null],
      ["status", "neq", "sent"],
    ]);
    expect(method(quotes, "select")[0]![0]).toContain("quotes!inner(");
    expect(method(quotes, "filter")).toEqual([
      ["archived_at", "is", null],
      ["status", "eq", "awaiting_review"],
    ]);
    expect(method(archive, "filter")).toEqual([["archived_at", "not.is", null]]);
  });

  it("a count error is thrown", async () => {
    const boom = new Error("nope");
    const { client } = fakeReader(() => ({ error: boom }));
    await expect(navCountsForTenant(client)).rejects.toBe(boom);
  });
});

describe("review screen — list filters, their exact counts, and the detail read", () => {
  it("a filter narrows the tab's query itself (so paging stays exact): awaiting, escalated (incl. error), flagged", async () => {
    const { client, queries } = fakeReader(() => ({ data: [] }));
    await listRequestsForTenant(client, { filter: "awaiting" });
    await listRequestsForTenant(client, { filter: "escalated" });
    await listRequestsForTenant(client, { filter: "flagged", quotedOnly: true });
    await listRequestsForTenant(client, { filter: "all" });
    expect(queries.map((q) => method(q, "filter"))).toEqual([
      [["archived_at", "is", null], ["status", "eq", "awaiting_review"]],
      [["archived_at", "is", null], ["status", "in", "(escalated,error)"]],
      [["archived_at", "is", null], ["injection_flag", "eq", "true"]],
      [["archived_at", "is", null]],
    ]);
  });

  it("counts every filter of a tab with exact head counts under the tab's own filters", async () => {
    const { client, queries } = fakeReader((calls) => {
      const f = JSON.stringify(method(calls, "filter"));
      return { count: f.includes("awaiting_review") ? 5 : f.includes("(escalated,error)") ? 1 : f.includes("injection_flag") ? 1 : 6 };
    });
    expect(await tabCountsForTenant(client, {})).toEqual({ all: 6, awaiting: 5, escalated: 1, flagged: 1 });
    expect(queries).toHaveLength(4);
    for (const calls of queries) {
      expect(method(calls, "select")[0]![1]).toEqual({ count: "exact", head: true });
      expect(method(calls, "filter")[0]).toEqual(["archived_at", "is", null]);
    }
    const quoted = fakeReader(() => ({ count: 0 }));
    await tabCountsForTenant(quoted.client, { quotedOnly: true });
    expect(quoted.queries.every((q) => String(method(q, "select")[0]![0]).includes("quotes!inner("))).toBe(true);
    const archived = fakeReader(() => ({ count: 0 }));
    await tabCountsForTenant(archived.client, { archived: true });
    expect(archived.queries.every((q) => JSON.stringify(method(q, "filter")[0]) === JSON.stringify(["archived_at", "not.is", null]))).toBe(true);
  });

  it("the detail read selects the stored extraction (the list never does — it is per request)", async () => {
    const id = "0e240000-0000-4000-8000-0000000000a1";
    const extraction = { overall_confidence: 0.8, origin: { raw: "Shanghai" } };
    const { client, queries } = fakeReader(() => ({ data: [rawRow(id, { extraction })] }));
    const v = await getRequestForTenant(client, id, { detail: true });
    expect(String(method(queries[0]!, "select")[0]![0])).toMatch(/\bextraction\b/);
    expect(v?.extraction).toEqual(extraction);
    await listRequestsForTenant(client, {});
    expect(String(method(queries[1]!, "select")[0]![0])).not.toMatch(/\bextraction\b/);
    expect(buildRequestView(rawRow(id)).extraction).toBeNull();
  });

  it("a v2 option keeps its exact total in minor units and currency (for Lowest / Fastest), beside the display total", () => {
    const view: QuoteViewV2 = {
      quote_version: 2, quote_currency: "EUR", cargo: "1 × 40' high cube", assumptions: [],
      options: [{ option_id: "o1", carrier_label: "Aurora Shipping", mode: "FCL", route: "Shanghai (CNSHA) → Rotterdam (NLRTM)", transit_days: 36, valid_until: "2026-11-04", notes: [], itemized: false, lines: [], included: ["Ocean freight"], total: { minor: "363853", currency: "EUR" }, fx_notes: [] }],
    };
    const q = v2(buildRequestView(rawRow("x", { quotes: [{ quote_version: 2, breakdown_snapshot: view }] })));
    expect(q.options[0]).toMatchObject({ total: "EUR 3,638.53", total_minor: "363853", currency: "EUR", itemized: false });
  });
});
