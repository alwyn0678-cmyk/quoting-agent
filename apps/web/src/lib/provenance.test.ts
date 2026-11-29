import { describe, it, expect } from "vitest";
import { FORBIDDEN_KEYS, fxRateText, parseProvenance, readProvenance, snapshotFor, sourceTrail, type RpcReader } from "./provenance.js";

/** What request_provenance (migration 0041) returns for m22 — plus, below, keys it must never carry. */
const M22 = {
  run: { kind: "priced", as_of: "2026-10-21", pricing_date: "2026-10-21", candidates: 3, presented: 3, lines_checked: 15, fx_checked: 3 },
  model_calls: 2,
  options: [
    {
      option_id: "c037e710", n: 1, carrier: "Aurora Shipping",
      lines: [
        { code: "OF", description: "Ocean freight", category: "FREIGHT", equipment: "45G1", mode: "FCL", origin: "CNSHA", destination: "NLRTM", rate_line_id: "linkport:CNSHA-NLRTM:AURORA_SHIPPING-FAK-Q4:45G1", charge_id: "OF", source_ref: "linkport-fcl-q4.xlsx!CNSHA-NLRTM!Aurora Shipping!45G1", tariff_id: "linkport-2026Q4", tariff_version: "2026-Q4-v3", content_hash: "869d88a5d68774d9c6acc44acacdd1b9516676ae338285e9090df0183b9fc2e7" },
        { code: "DOC", description: "Documentation", category: "DOCUMENT", equipment: null, mode: "FCL", origin: "CNSHA", destination: "NLRTM", rate_line_id: "linkport:CNSHA-NLRTM:AURORA_SHIPPING-FAK-Q4:45G1", charge_id: "DOC", source_ref: null, tariff_id: "linkport-2026Q4", tariff_version: "2026-Q4-v3", content_hash: "869d" },
      ],
      fx: [{ from: "USD", to: "EUR", base: "EUR", rate_from: "1.1234", rate_to: "1", source: "ECB euro foreign exchange reference rates", as_of: "2026-10-21" }],
    },
  ],
  snapshots: [],
};

/** Every key anywhere in a value. */
function keysOf(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) v.forEach((x) => keysOf(x, out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) (out.add(k), keysOf(x, out));
  return out;
}

describe("receipt provenance — what reaches the browser", () => {
  it("parses the RPC's provenance", () => {
    const p = parseProvenance(M22)!;
    expect(p.run).toEqual(M22.run);
    expect(p.model_calls).toBe(2);
    expect(p.options[0]!.lines.map((l) => l.code)).toEqual(["OF", "DOC"]);
    expect(p.options[0]!.fx[0]).toEqual(M22.options[0]!.fx[0]);
  });

  it("is an allowlist: buy, sell, rates, margins and amounts are dropped even if a payload carried them", () => {
    const poisoned = structuredClone(M22) as Record<string, unknown> & typeof M22;
    Object.assign(poisoned, { margin_rule_ids: ["linkport-fcl-default"], totals: { quote: { minor: "363853" } } });
    Object.assign(poisoned.run, { margin: "12" });
    Object.assign(poisoned.options[0]!, { buy: { minor: "293500", currency: "USD" }, totals: { by_currency: [] }, price_kind: "BUY" });
    Object.assign(poisoned.options[0]!.lines[0]!, { buy: { minor: "293500" }, sell: { minor: "322850" }, rate: "2935", qty: "1", margin_rule_id: "linkport-fcl-default", clamped: null });
    Object.assign(poisoned.options[0]!.fx[0]!, { input_minor: "366850", output_minor: "326553", kind: "SELL" });
    const p = parseProvenance(poisoned)!;
    const keys = keysOf(p);
    for (const k of FORBIDDEN_KEYS) expect(keys.has(k), k).toBe(false);
    expect(JSON.stringify(p)).not.toMatch(/293500|322850|366850|326553|2935\b|margin/i);
    expect(p).toEqual(parseProvenance(M22));
  });

  it("fails closed: a malformed payload is no provenance, a malformed line or option is dropped", () => {
    expect(parseProvenance(null)).toBeNull();
    expect(parseProvenance("x")).toBeNull();
    expect(parseProvenance({ options: "x" })).toBeNull();
    const bad = structuredClone(M22);
    (bad.options[0]!.lines[0] as Record<string, unknown>).code = 7;
    expect(parseProvenance(bad)!.options[0]!.lines.map((l) => l.code)).toEqual(["DOC"]);
    expect(parseProvenance({ ...M22, run: { kind: "priced", candidates: "3" } })!.run).toBeNull();
  });

  it("an RPC error is no provenance (the drawer says so), never a crash", async () => {
    const ok: RpcReader = { rpc: async () => ({ data: M22, error: null }) };
    const err: RpcReader = { rpc: async () => ({ data: null, error: { code: "QA404" } }) };
    let called: unknown[] = [];
    const spy: RpcReader = { rpc: async (fn, args) => ((called = [fn, args]), { data: M22, error: null }) };
    expect((await readProvenance(ok, "9a1b0c4e-7f5d-4b0e-9d7e-4d2b8d7c6a10"))?.run?.lines_checked).toBe(15);
    expect(await readProvenance(err, "9a1b0c4e-7f5d-4b0e-9d7e-4d2b8d7c6a10", () => {})).toBeNull();
    expect(await readProvenance(ok, "not-a-uuid")).toBeNull();
    await readProvenance(spy, "9a1b0c4e-7f5d-4b0e-9d7e-4d2b8d7c6a10");
    expect(called).toEqual(["request_provenance", { p_request_id: "9a1b0c4e-7f5d-4b0e-9d7e-4d2b8d7c6a10" }]);
  });

  it("reads a source reference as its trail: file › table › carrier › equipment", () => {
    expect(sourceTrail("linkport-fcl-q4.xlsx!CNSHA-NLRTM!Aurora Shipping!45G1")).toEqual(["linkport-fcl-q4.xlsx", "CNSHA-NLRTM", "Aurora Shipping", "45G1"]);
    expect(sourceTrail(null)).toEqual([]);
  });

  it("states an FX rate as the snapshot gives it: units per one base", () => {
    expect(fxRateText(M22.options[0]!.fx[0]!)).toBe("1 EUR = 1.1234 USD");
    expect(fxRateText({ from: "EUR", to: "USD", base: "EUR", rate_from: "1", rate_to: "1.1234", source: "", as_of: "" })).toBe("1 EUR = 1.1234 USD");
    expect(fxRateText({ from: "GBP", to: "USD", base: "EUR", rate_from: "0.85", rate_to: "1.12", source: "", as_of: "" })).toBe("1 EUR = 0.85 GBP = 1.12 USD");
  });

  it("finds the activation record of a line's tariff version, when one exists", () => {
    const snap = { tariff_id: "linkport-2026Q4", version: "2026-Q4-v3", valid_from: "2026-10-01", valid_to: "2026-12-31", status: "active", activated_by_email: "rev@x.example", activated_at: "2026-10-01T09:00:00Z", file_name: "q4.xlsx" };
    const p = parseProvenance({ ...M22, snapshots: [snap] })!;
    expect(snapshotFor(p, p.options[0]!.lines[0]!)).toEqual(snap);
    expect(snapshotFor(parseProvenance(M22)!, p.options[0]!.lines[0]!)).toBeNull();
  });
});
