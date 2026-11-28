import { describe, it, expect } from "vitest";
import type { TariffWire } from "../../../core/src/tariff/model.js";
import { TariffConfigError, legacyStaticSource, type RpcClient } from "./tariff-source.js";
import { CompositeTariffSource } from "./composite.js";
import { MAX_CANONICAL_TARIFFS_PER_READ, SupabaseCanonicalTariffSource, type SnapshotRow } from "./canonical.js";

const TENANT = "0e36aaaa-0000-4000-8000-000000000001";
const AIR = { mode: "AIR", origin: "AMS", destination: "JFK" };

/** A small, valid AIR tariff (rates INVENTED) as an activated snapshot holds it. */
function airWire(id: string, over: Partial<TariffWire> = {}): TariffWire {
  return {
    id, tenant_id: TENANT, version: "v1", source: { kind: "sheet", ref: `${id}.xlsx` },
    valid_from: "2026-12-01", valid_to: "2027-02-28", port_groups: {},
    lines: [{
      id: `${id}:AMS-JFK`, offer_id: `${id}-O1`, mode: "AIR", carrier: "Polderwing Cargo",
      origin: { iata: "AMS" }, destination: { iata: "JFK" }, priority: 0, price_kind: "BUY", source_ref: `sha256:ab · Rates!B${id.length}`,
      charges: [{ id: "AF", code: "AF", description: "Air freight", category: "FREIGHT", basis: "PER_KG_CHARGEABLE", rate: "2.50", currency: "EUR" }],
    }],
    ...over,
  };
}
const row = (wire: unknown, over: Partial<SnapshotRow> = {}): SnapshotRow => {
  const w = wire as TariffWire;
  return { snapshot_id: `snap-${w.id}`, tariff_id: w.id, version: w.version, content_hash: "h", tariff: wire, ...over };
};

/** A fake Supabase client: records each RPC and answers it. */
function fakeClient(answer: (fn: string, args: Record<string, unknown>) => { data: unknown; error: unknown }) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const client: RpcClient = { rpc: async (fn, args) => { calls.push({ fn, args }); return answer(fn, args); } };
  return { client, calls };
}

describe("SupabaseCanonicalTariffSource (P2a B2): the tenant's activated snapshots in effect", () => {
  it("asks get_tariff_snapshots for the tenant, the request's mode and the pricing date, and loads each snapshot", async () => {
    const { client, calls } = fakeClient(() => ({ data: [row(airWire("air-a")), row(airWire("air-b"))], error: null }));
    const tariffs = await new SupabaseCanonicalTariffSource(client).snapshot(TENANT, { ...AIR, asOf: "2026-12-20" });
    expect(calls).toEqual([{ fn: "get_tariff_snapshots", args: { p_tenant_id: TENANT, p_mode: "AIR", p_as_of: "2026-12-20" } }]);
    expect(tariffs.map((t) => `${t.id}@${t.version}`)).toEqual(["air-a@v1", "air-b@v1"]);
    expect(tariffs[0]!.content_hash).toMatch(/^[0-9a-f]{64}$/); // the loader's own hash, which receipts carry
  });

  it("without a pricing date it asks for today's (UTC)", async () => {
    const { client, calls } = fakeClient(() => ({ data: [], error: null }));
    await new SupabaseCanonicalTariffSource(client, () => "2026-11-27").snapshot(TENANT, AIR);
    expect(calls[0]!.args.p_as_of).toBe("2026-11-27");
  });

  it("no activated snapshot for the mode → no tariffs (the engine names the missing rate)", async () => {
    const { client } = fakeClient(() => ({ data: [], error: null }));
    expect(await new SupabaseCanonicalTariffSource(client).snapshot(TENANT, AIR)).toEqual([]);
  });

  it("a snapshot that fails to load is a tariff_config_error naming that snapshot only — never a crash", async () => {
    const broken = airWire("air-bad", { lines: [{ ...airWire("x").lines[0]!, id: "air-bad:XXX", destination: { iata: "XXX" } }] });
    const { client } = fakeClient(() => ({ data: [row(airWire("air-ok")), row(broken)], error: null }));
    const err = await new SupabaseCanonicalTariffSource(client).snapshot(TENANT, AIR).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TariffConfigError);
    const e = err as TariffConfigError;
    expect(e.errors.length).toBeGreaterThan(0);
    for (const line of e.errors) expect(line).toContain("snapshot snap-air-bad (tariff 'air-bad' version 'v1')");
    expect(e.message).toContain("air-bad");
    expect(e.message).not.toContain("air-ok");
  });

  it("a snapshot whose tariff names another tenant, id or version than its row is refused", async () => {
    for (const wire of [airWire("air-a", { tenant_id: "another-tenant" }), airWire("air-a", { version: "v2" })]) {
      const { client } = fakeClient(() => ({ data: [row(wire, { tariff_id: "air-a", version: "v1" })], error: null }));
      await expect(new SupabaseCanonicalTariffSource(client).snapshot(TENANT, AIR)).rejects.toBeInstanceOf(TariffConfigError);
    }
    const { client } = fakeClient(() => ({ data: [row(airWire("air-a"), { tariff_id: "air-z" })], error: null }));
    await expect(new SupabaseCanonicalTariffSource(client).snapshot(TENANT, AIR)).rejects.toThrow(/does not match its row/);
  });

  it(`more than ${MAX_CANONICAL_TARIFFS_PER_READ} snapshots for one mode → tariff_config_error (a bounded read, never a silent cut)`, async () => {
    const rows = Array.from({ length: MAX_CANONICAL_TARIFFS_PER_READ + 1 }, (_, i) => row(airWire(`air-${i}`)));
    const { client } = fakeClient(() => ({ data: rows, error: null }));
    await expect(new SupabaseCanonicalTariffSource(client).snapshot(TENANT, AIR)).rejects.toThrow(/more than 50/);
  });

  it("a database error propagates as is (infrastructure: the durable job retries)", async () => {
    const down = new Error("connection reset");
    const { client } = fakeClient(() => ({ data: null, error: down }));
    const err = await new SupabaseCanonicalTariffSource(client).snapshot(TENANT, AIR).catch((e: unknown) => e);
    expect(err).toBe(down);
    expect(err).not.toBeInstanceOf(TariffConfigError);
  });

  it("get_tariff_snapshots missing (PGRST202: a database without 0036) → one structured warning, no snapshots", async () => {
    const missing = { code: "PGRST202", message: "Could not find the function public.get_tariff_snapshots(p_as_of, p_mode, p_tenant_id) in the schema cache", details: null, hint: null };
    const { client } = fakeClient(() => ({ data: null, error: missing }));
    const warnings: Record<string, unknown>[] = [];
    const source = new SupabaseCanonicalTariffSource(client, () => "2026-11-27", (line) => warnings.push(line));
    expect(await source.snapshot(TENANT, AIR)).toEqual([]);
    expect(await source.snapshot(TENANT, { ...AIR, mode: "LTL" })).toEqual([]);
    expect(warnings).toEqual([{
      level: "warn", event: "canonical_tariffs_unavailable", rpc: "get_tariff_snapshots", code: "PGRST202",
      tenant_id: TENANT, mode: "AIR", detail: "the database has no get_tariff_snapshots (migration 0036): pricing from the legacy rate cards only",
    }]);
  });

  it("legacy FCL keeps pricing on a database without 0036: the composite source returns the legacy card alone", async () => {
    const { client } = fakeClient(() => ({ data: null, error: { code: "PGRST202", message: "Could not find the function" } }));
    const composite = new CompositeTariffSource([legacyStaticSource(TENANT), new SupabaseCanonicalTariffSource(client, undefined, () => {})]);
    const tariffs = await composite.snapshot(TENANT, { mode: "FCL", origin: "NLRTM", destination: "USNYC" });
    expect(tariffs.length).toBe(1);
    expect(tariffs[0]!.lines.every((l) => l.mode === "FCL")).toBe(true);
  });

  it("every other database error still throws as is, and logs nothing", async () => {
    for (const error of [{ code: "42501", message: "permission denied for function get_tariff_snapshots" },
                         { code: "PGRST301", message: "JWT expired" }, { code: "42883", message: "function does not exist" }]) {
      const { client } = fakeClient(() => ({ data: null, error }));
      const warnings: unknown[] = [];
      const err = await new SupabaseCanonicalTariffSource(client, undefined, (l) => warnings.push(l)).snapshot(TENANT, AIR).catch((e: unknown) => e);
      expect(err).toBe(error);
      expect(warnings).toEqual([]);
    }
  });

  it("an answer that is not a list of rows is an error, not an empty snapshot", async () => {
    const { client } = fakeClient(() => ({ data: { snapshot_id: "x" }, error: null }));
    await expect(new SupabaseCanonicalTariffSource(client).snapshot(TENANT, AIR)).rejects.toThrow(/get_tariff_snapshots/);
  });
});
