import { describe, it, expect } from "vitest";
import { buildUsageView, listUsageForTenant, USAGE_ROW_LIMIT, type RawUsageRow, type UsageReader } from "./usage.js";

/** usage_summary() as PostgREST returns it: a one-row table (bigint/numeric may arrive as strings). */
const summary = (runs: number | string, input: number | string, output: number | string, cost: number | string) => [
  { runs, input_tokens: input, output_tokens: output, est_cost_usd: cost },
];

describe("P-1C.6 — usage view (observability)", () => {
  it("surfaces well-formed usage on BOTH quote and escalate paths + tenant totals (T13 parity)", () => {
    const rows: RawUsageRow[] = [
      {
        id: "u1",
        request_id: "rq",
        event: "quote",
        model: "claude-sonnet-4-6 (extract), claude-haiku-4-5-20251001 (draft)",
        input_tokens: 1200,
        output_tokens: 350,
        est_cost_usd: 0.044,
        created_at: "2026-05-25T10:00:00Z",
      },
      {
        id: "u2",
        request_id: "re",
        event: "escalate",
        model: "claude-sonnet-4-6 (extract)",
        input_tokens: 800,
        output_tokens: 120,
        est_cost_usd: 0.021,
        created_at: "2026-05-25T09:00:00Z",
      },
    ];

    const view = buildUsageView(rows, summary(2, 2000, 470, 0.065));

    expect(view.rows).toHaveLength(2);
    for (const r of view.rows) {
      // T13: model present, tokens > 0, est cost >= 0 — on both paths
      expect(typeof r.model).toBe("string");
      expect((r.model ?? "").length).toBeGreaterThan(0);
      expect(r.input_tokens).toBeGreaterThan(0);
      expect(r.output_tokens).toBeGreaterThan(0);
      expect(r.est_cost_usd).toBeGreaterThanOrEqual(0);
    }
    expect(view.rows.map((r) => r.event).sort()).toEqual(["escalate", "quote"]); // both paths present
    expect(view.totals.runs).toBe(2);
    expect(view.totals.input_tokens).toBe(2000);
    expect(view.totals.output_tokens).toBe(470);
    expect(view.totals.est_cost_usd).toBeCloseTo(0.065, 6);
  });

  it("coerces nullable/string numerics and ignores non-usage rows (no model recorded)", () => {
    const rows: RawUsageRow[] = [
      { id: "u1", request_id: "r1", event: "quote", model: "m", input_tokens: null, output_tokens: 10, est_cost_usd: "0.5", created_at: "t1" },
      { id: "u2", request_id: "r2", event: "received", model: null, input_tokens: null, output_tokens: null, est_cost_usd: null, created_at: "t2" },
    ];
    const view = buildUsageView(rows, summary("1", "0", "10", "0.5"));
    expect(view.rows).toHaveLength(1); // the no-model 'received' row is not a usage row
    expect(view.rows[0]?.input_tokens).toBe(0); // null -> 0
    expect(view.rows[0]?.est_cost_usd).toBe(0.5); // string -> number
    expect(view.totals).toEqual({ runs: 1, input_tokens: 0, output_tokens: 10, est_cost_usd: 0.5 }); // string -> number
  });
});

describe("P0 audit trail — attributed transition rows never count as model runs", () => {
  it("excludes transition/archived rows (no model) from usage rows", () => {
    const view = buildUsageView(
      [
        { id: "u1", request_id: "r", event: "quote", model: "anthropic/claude-opus-5-5 (extract)", input_tokens: 10, output_tokens: 5, est_cost_usd: 0.001, created_at: "2026-10-21T10:00:00Z" },
        { id: "t1", request_id: "r", event: "transition", model: null, input_tokens: null, output_tokens: null, est_cost_usd: null, created_at: "2026-10-21T10:00:01Z" },
        { id: "a1", request_id: "r", event: "archived", model: null, input_tokens: null, output_tokens: null, est_cost_usd: null, created_at: "2026-10-21T10:00:02Z" },
      ],
      summary(1, 10, 5, 0.001),
    );
    expect(view.rows.map((r) => r.id)).toEqual(["u1"]);
    expect(view.totals.runs).toBe(1);
  });
});

describe("C4 / L3 — usage totals come from usage_summary(), never from summing a fetched page", () => {
  const usageRow = (i: number): RawUsageRow => ({
    id: `u${i}`,
    request_id: `r${i}`,
    event: "quote",
    model: "m",
    input_tokens: 10,
    output_tokens: 5,
    est_cost_usd: 0.001,
    created_at: "2026-11-01T10:00:00Z",
  });

  it("totals are the RPC's, even when far more runs exist than the rows fetched", () => {
    const view = buildUsageView([usageRow(1)], summary(1500, 15000, 7500, "1.5"));
    expect(view.totals).toEqual({ runs: 1500, input_tokens: 15000, output_tokens: 7500, est_cost_usd: 1.5 });
    expect(view.rows).toHaveLength(1);
  });

  it("accepts the RPC row as an object as well as a one-row array", () => {
    expect(buildUsageView([], { runs: 3, input_tokens: 30, output_tokens: 9, est_cost_usd: 0.3 }).totals.runs).toBe(3);
  });

  it("a missing summary row is an error, never shown as zero usage", () => {
    for (const bad of [[], null, undefined, "x"]) expect(() => buildUsageView([], bad)).toThrow(/usage_summary/);
  });

  type Call = [string, ...unknown[]];
  function fakeUsage(over: { rows?: unknown; rowsError?: unknown; rpc?: unknown; rpcError?: unknown } = {}) {
    const calls: Call[] = [];
    const rowsResult = { data: over.rows ?? [], error: over.rowsError ?? null };
    const q: Record<string, unknown> = {};
    for (const m of ["select", "not", "order", "limit"]) {
      q[m] = (...a: unknown[]) => {
        calls.push([m, ...a]);
        return q;
      };
    }
    q.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(rowsResult).then(ok, ko);
    const client = {
      from: (t: string) => {
        calls.push(["from", t]);
        return q;
      },
      rpc: (fn: string, ...a: unknown[]) => {
        calls.push(["rpc", fn, ...a]);
        return Promise.resolve({ data: over.rpc ?? summary(0, 0, 0, 0), error: over.rpcError ?? null });
      },
    };
    return { client: client as unknown as UsageReader, calls };
  }
  const args = (calls: Call[], m: string) => calls.filter((c) => c[0] === m).map((c) => c.slice(1));

  it("listUsageForTenant calls usage_summary() and fetches only the latest usage rows, bounded", async () => {
    const { client, calls } = fakeUsage({ rows: [usageRow(1)], rpc: summary(1200, 1, 2, 3) });
    const view = await listUsageForTenant(client);
    expect(args(calls, "rpc")).toEqual([["usage_summary"]]);
    expect(args(calls, "from")).toEqual([["audit_log"]]);
    expect(args(calls, "not")).toEqual([["model", "is", null]]); // usage rows only, so the bound is spent on runs
    expect(args(calls, "order")).toEqual([["created_at", { ascending: false }]]);
    expect(args(calls, "limit")).toEqual([[USAGE_ROW_LIMIT]]);
    expect(USAGE_ROW_LIMIT).toBeLessThanOrEqual(200);
    expect(view.totals.runs).toBe(1200);
    expect(view.rows).toHaveLength(1);
  });

  it("an RPC or row-query error is thrown", async () => {
    const boom = new Error("denied");
    await expect(listUsageForTenant(fakeUsage({ rpcError: boom }).client)).rejects.toBe(boom);
    await expect(listUsageForTenant(fakeUsage({ rowsError: boom }).client)).rejects.toBe(boom);
  });
});

describe("Stage 2 — the usage table's model column", () => {
  it("splits the recorded model string into its steps (pipeline/run.ts usageOf: \"<model> (extract), <model> (draft)\")", async () => {
    const { modelSteps } = await import("./usage.js");
    expect(modelSteps("claude-x (extract), gpt-y (draft)")).toEqual([{ model: "claude-x", step: "extract" }, { model: "gpt-y", step: "draft" }]);
    expect(modelSteps("demo/replay (extract)")).toEqual([{ model: "demo/replay", step: "extract" }]);
    expect(modelSteps("plain-model")).toEqual([{ model: "plain-model", step: null }]);
    expect(modelSteps(null)).toEqual([]);
  });
});

