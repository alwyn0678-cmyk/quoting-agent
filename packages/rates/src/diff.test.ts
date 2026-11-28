import { describe, expect, it } from "vitest";
import type { RateLineWire, TariffWire } from "../../core/src/tariff/model.js";
import { diffTariffs } from "./diff.js";
import type { InterpretResult } from "./interpret.js";
import type { ImportTariff } from "./tariff.js";
import { G03_CATALOG, G03_MAPPING, G03_SHEETS } from "./testing/golden/g03.js";
import { importSheets } from "./testing/import.js";

/** P2a A5: the diff against the active snapshot (research D7, the Maersk "Changed Corridors" shape). */

const g03 = (): Promise<InterpretResult> => importSheets(G03_SHEETS, G03_MAPPING, { catalog: G03_CATALOG });
const find = (t: TariffWire, carrier: string, pod: string, equipment: string): RateLineWire =>
  t.lines.find((l) => l.carrier === carrier && "unlocode" in l.destination && l.destination.unlocode === pod && l.equipment === equipment
    && l.origin && "unlocode" in l.origin)!;

/** The previous snapshot: G03 as it was before this sheet — three freight rates, one validity, one more lane, two fewer lines. */
function previousOf(next: readonly ImportTariff[]): TariffWire[] {
  const prev = structuredClone(next) as TariffWire[];
  const t = prev[0]!;
  find(t, "Northwind Lines", "CNSHA", "45G1").charges[0]!.rate = "2400"; // → 3050: +27.08 %
  find(t, "Northwind Lines", "CNSHA", "42G1").charges[0]!.rate = "2360"; // → 2950: +25.00 % (not over 25)
  const jebelAli = t.lines.find((l) => l.carrier === "Meridian Container Line" && "unlocode" in l.destination
    && l.destination.unlocode === "AEJEA" && l.equipment === "22G1")!;
  jebelAli.charges[0]!.rate = "1500"; // → 1450: −3.33 %
  find(t, "Meridian Container Line", "CNNGB", "22G1").valid_to = "2027-02-28";
  t.lines = t.lines.filter((l) => !("unlocode" in l.destination && l.destination.unlocode === "VNSGN"));
  const nyc = structuredClone(find(t, "Northwind Lines", "CNSHA", "45G1"));
  t.lines.push({ ...nyc, id: "prev:nyc", destination: { unlocode: "USNYC" }, source_ref: "sha256:prev · FCL Q4!I9 · elbkai/fcl-wide@1" });
  return prev;
}

describe("buckets: ADDED, REMOVED, CHANGED with Δ and Δ%, VALIDITY_ONLY, UNCHANGED counted", () => {
  it("each charge lands in one bucket; the counts add up to every charge on both sides", async () => {
    const r = await g03();
    const d = diffTariffs(previousOf(r.tariffs), r.tariffs, r.lines);
    // 25 lines now: 67 charges; 2 VNSGN lines (OF + ETS each) are new; the NYC line (OF, BAF, ETS) is gone.
    expect(d.counts).toEqual({ CHANGED: 3, ADDED: 4, REMOVED: 3, VALIDITY_ONLY: 3, UNCHANGED: 57 });
    expect(d.rows.filter((x) => x.bucket === "ADDED").map((x) => x.key_text)).toEqual([
      "FCL · Hanse Ocean Carriers · DEBRV · VNSGN · 22G1 · ETS · BUY",
      "FCL · Hanse Ocean Carriers · DEBRV · VNSGN · 22G1 · OF · BUY",
      "FCL · Hanse Ocean Carriers · DEBRV · VNSGN · 45G1 · ETS · BUY",
      "FCL · Hanse Ocean Carriers · DEBRV · VNSGN · 45G1 · OF · BUY",
    ]);
    expect(d.rows.filter((x) => x.bucket === "VALIDITY_ONLY").map((x) => [x.key.charge, x.old!.valid_to, x.new!.valid_to])).toEqual([
      ["BAF", "2027-02-28", "2027-03-31"], ["ETS", "2027-02-28", "2027-03-31"], ["OF", "2027-02-28", "2027-03-31"],
    ]);
  });

  it("CHANGED rows come first, largest |Δ%| first, each with old → new, Δ, Δ% and both source cells", async () => {
    const r = await g03();
    const d = diffTariffs(previousOf(r.tariffs), r.tariffs, r.lines);
    expect(d.rows.slice(0, 3).map((x) => [x.key_text, x.changes, x.max_abs_delta_pct])).toEqual([
      ["FCL · Northwind Lines · DEHAM · CNSHA · 45G1 · OF · BUY",
        [{ field: "rate", old: "2400", new: "3050", delta: "650", delta_pct: "27.08" }], "27.08"],
      ["FCL · Northwind Lines · DEHAM · CNSHA · 42G1 · OF · BUY",
        [{ field: "rate", old: "2360", new: "2950", delta: "590", delta_pct: "25" }], "25"],
      ["FCL · Meridian Container Line · DEBRV · AEJEA · 22G1 · OF · BUY",
        [{ field: "rate", old: "1500", new: "1450", delta: "-50", delta_pct: "-3.33" }], "3.33"],
    ]);
    expect(d.rows[0]!.new!.source).toBe("FCL Q1!I6");
    expect(d.rows[0]!.old!.source).toMatch(/^sha256:[0-9a-f]{64} · FCL Q1!I6 · elbkai\/fcl-wide@2$/);
    expect(d.rows.find((x) => x.bucket === "REMOVED")!.old!.source).toBe("sha256:prev · FCL Q4!I9 · elbkai/fcl-wide@1");
  });

  it("lane coverage before and after: the new lane is added, the NYC lane dropped, the rest kept", async () => {
    const r = await g03();
    const d = diffTariffs(previousOf(r.tariffs), r.tariffs, r.lines);
    expect(d.coverage.filter((l) => l.status !== "kept")).toEqual([
      {
        mode: "FCL", carrier: "Hanse Ocean Carriers", origin: "DEBRV", destination: "VNSGN",
        before: [], after: ["22G1", "45G1"], status: "added",
      },
      { mode: "FCL", carrier: "Northwind Lines", origin: "DEHAM", destination: "USNYC", before: ["45G1"], after: [], status: "dropped" },
    ]);
    expect(d.coverage.filter((l) => l.status === "kept")).toHaveLength(8);
  });

  it("a first import (no active snapshot) is all ADDED; the same snapshot is all UNCHANGED", async () => {
    const r = await g03();
    expect(diffTariffs([], r.tariffs, r.lines).counts).toEqual({ CHANGED: 0, ADDED: 67, REMOVED: 0, VALIDITY_ONLY: 0, UNCHANGED: 0 });
    const same = diffTariffs(r.tariffs, r.tariffs, r.lines);
    expect([same.counts.UNCHANGED, same.rows]).toEqual([67, []]);
  });
});

describe("what a change is", () => {
  const charge = (over: object) => ({
    id: "OF", code: "OF", description: "Ocean freight", category: "FREIGHT" as const, basis: "PER_CONTAINER" as const,
    rate: "100", currency: "USD", ...over,
  });
  const tariff = (lines: Partial<RateLineWire>[]): TariffWire => ({
    id: "T", tenant_id: "x", version: "v", source: { kind: "test", ref: "t" }, valid_from: "2027-01-01", valid_to: "2027-03-31",
    port_groups: {},
    lines: lines.map((l, i) => ({
      id: `L${i}`, offer_id: "O", mode: "FCL", carrier: "C", origin: { unlocode: "DEHAM" }, destination: { unlocode: "CNSHA" },
      equipment: "22G1",
      priority: 0, price_kind: "BUY", source_ref: `ref${i}`, charges: [charge({})], ...l,
    })) as RateLineWire[],
  });
  it("a currency change is named without a Δ; an old amount of 0 has a Δ but no Δ%; decimal spelling is not a change", () => {
    const cur = diffTariffs([tariff([{}])], [tariff([{ charges: [charge({ currency: "EUR" })] }])]);
    expect(cur.rows[0]!.changes).toEqual([{ field: "currency", old: "USD", new: "EUR", delta: null, delta_pct: null }]);
    const zero = diffTariffs([tariff([{ charges: [charge({ rate: "0" })] }])], [tariff([{}])]);
    expect(zero.rows[0]!.changes).toEqual([{ field: "rate", old: "0", new: "100", delta: "100", delta_pct: null }]);
    expect(diffTariffs([tariff([{ charges: [charge({ rate: "100.00" })] }])], [tariff([{}])]).counts.UNCHANGED).toBe(1);
  });
  it("two validity periods of one key pair by their start dates", () => {
    const prev = tariff([
      { valid_from: "2027-01-01", valid_to: "2027-01-31" },
      { valid_from: "2027-02-01", valid_to: "2027-02-28", charges: [charge({ rate: "120" })] },
    ]);
    const next = tariff([{ valid_from: "2027-01-01", valid_to: "2027-01-31", charges: [charge({ rate: "110" })] }]);
    const d = diffTariffs([prev], [next]);
    const rows = d.rows.map((r) => [r.bucket, r.old?.valid_from ?? null, r.changes.map((c) => c.delta_pct)]);
    expect(rows).toEqual([["CHANGED", "2027-01-01", ["10"]], ["REMOVED", "2027-02-01", []]]);
  });
});

describe("the diff's hash is stable: it is stored with the activation", () => {
  it("the same snapshots give the same hash whatever the line order; any change moves it", async () => {
    const r = await g03();
    const prev = previousOf(r.tariffs);
    const h = diffTariffs(prev, r.tariffs, r.lines).hash;
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    const shuffled = structuredClone(prev);
    shuffled[0]!.lines.reverse();
    expect(diffTariffs(shuffled, r.tariffs, r.lines).hash).toBe(h);
    const moved = structuredClone(prev);
    moved[0]!.lines[0]!.charges[0]!.rate = "1849";
    expect(diffTariffs(moved, r.tariffs, r.lines).hash).not.toBe(h);
  });
});
