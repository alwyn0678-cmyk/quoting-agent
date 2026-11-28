import { describe, it, expect } from "vitest";
import { loadTariff, type TariffWire } from "../../../core/src/tariff/model.js";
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
/** loadTariff's content hash of a wire — what the producer stores as canonical_hash (migration 0039). */
const canonicalHash = (wire: unknown): string | null => {
  const r = loadTariff(wire);
  return r.ok ? r.tariff.content_hash : null;
};
const row = (wire: unknown, over: Partial<SnapshotRow> = {}): SnapshotRow => {
  const w = wire as TariffWire;
  return {
    snapshot_id: `snap-${w.id}`, tariff_id: w.id, version: w.version, content_hash: "h",
    canonical_hash: canonicalHash(wire) ?? "0".repeat(64), reviewer_valid_to: null, tariff: wire, ...over,
  };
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
    expect(MAX_CANONICAL_TARIFFS_PER_READ).toBe(500); // get_tariff_snapshots' own bound (migration 0039)
    const one = row(airWire("air-x"));
    const rows = Array.from({ length: MAX_CANONICAL_TARIFFS_PER_READ + 1 }, (_, i) => ({ ...one, snapshot_id: `snap-${i}` }));
    const { client } = fakeClient(() => ({ data: rows, error: null }));
    await expect(new SupabaseCanonicalTariffSource(client).snapshot(TENANT, AIR)).rejects.toThrow(/more than 500/);
  });

  it("get_tariff_snapshots' own bound (QA413: over 500 tariffs) → tariff_config_error naming the mode, not an infrastructure retry", async () => {
    const tooMany = {
      code: "QA413", details: null, hint: null,
      message: "get_tariff_snapshots: tenant x has 501 AIR tariffs active or in effect on 2026-12-20, more than the 500 one read returns",
    };
    const { client } = fakeClient(() => ({ data: null, error: tooMany }));
    const err = await new SupabaseCanonicalTariffSource(client).snapshot(TENANT, AIR).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TariffConfigError);
    expect((err as TariffConfigError).message).toMatch(/more than 500 AIR tariffs active or in effect/);
  });

  it("a tariff that starts after the as-of date is returned and priced by the engine on the dates (not dropped by the read)", async () => {
    const later = airWire("air-q2", { valid_from: "2027-04-01", valid_to: "2027-06-30" });
    const { client } = fakeClient(() => ({ data: [row(airWire("air-q1")), row(later)], error: null }));
    const tariffs = await new SupabaseCanonicalTariffSource(client).snapshot(TENANT, { ...AIR, asOf: "2027-01-15" });
    expect(tariffs.map((t) => t.id)).toEqual(["air-q1", "air-q2"]);
  });

  it("a snapshot whose loadTariff hash is not its stored canonical_hash → tariff_config_error naming that snapshot", async () => {
    const moved = row(airWire("air-moved"), { canonical_hash: "a".repeat(64) });
    const { client } = fakeClient(() => ({ data: [row(airWire("air-ok")), moved], error: null }));
    const err = await new SupabaseCanonicalTariffSource(client).snapshot(TENANT, AIR).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TariffConfigError);
    const e = err as TariffConfigError;
    expect(e.errors).toHaveLength(1);
    expect(e.errors[0]).toContain("snapshot snap-air-moved (tariff 'air-moved' version 'v1')");
    expect(e.errors[0]).toContain(`canonical hash ${"a".repeat(64)}`);
    expect(e.message).not.toContain("air-ok");
  });

  it("each tariff returned carries the very hash stored at import — what its receipts name", async () => {
    const wire = airWire("air-a");
    const { client } = fakeClient(() => ({ data: [row(wire)], error: null }));
    const [t] = await new SupabaseCanonicalTariffSource(client).snapshot(TENANT, AIR);
    expect(t!.content_hash).toBe(canonicalHash(wire));
  });

  it("no canonical_hash: accepted only where the reviewer's end date filled the snapshot (INGEST_UFN); anywhere else refused", async () => {
    const filled = row(airWire("air-ufn"), { canonical_hash: null, reviewer_valid_to: "2027-02-28" });
    const ok = fakeClient(() => ({ data: [filled], error: null }));
    expect((await new SupabaseCanonicalTariffSource(ok.client).snapshot(TENANT, AIR)).map((t) => t.id)).toEqual(["air-ufn"]);
    // stored without one (activated before migration 0039), or read from a database without 0039's columns
    const { canonical_hash: _hash, reviewer_valid_to: _end, ...pre0039 } = row(airWire("air-old"));
    for (const r of [row(airWire("air-old"), { canonical_hash: null }), pre0039 as SnapshotRow]) {
      const { client } = fakeClient(() => ({ data: [r], error: null }));
      const err = await new SupabaseCanonicalTariffSource(client).snapshot(TENANT, AIR).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(TariffConfigError);
      expect((err as TariffConfigError).errors[0]).toMatch(/snapshot snap-air-old .*no canonical hash/);
    }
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
