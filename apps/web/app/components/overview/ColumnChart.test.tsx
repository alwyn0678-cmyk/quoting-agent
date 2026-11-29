import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { niceTicks } from "../../../src/lib/overview";
import { ColumnChart, type ChartColumn, type ChartPart } from "./ColumnChart";

/**
 * The chart's geometry against its axis, from the rendered markup: each column's bar is its total's height on the scale
 * (so its top sits at its value on the y axis), and its segments share the whole bar in proportion (their flex-grow
 * sums to 1 — a sum below 1 would leave part of the bar empty, as dollars below 1 did: a $0.18 day drawn at 0.18²).
 */
const col = (key: string, parts: ChartPart[]): ChartColumn => {
  const total = parts.reduce((s, p) => s + p.value, 0);
  return { key, label: key, long: key, parts, total, totalText: String(total), aria: key };
};
const spend = (usd: number): ChartPart => ({ mark: "mk-s", name: "runs", value: usd, text: String(usd) });

interface Bar { heightPct: number; grows: number[] }
function render(columns: ChartColumn[], max: number, integer = false): { bars: Bar[]; ticks: { value: string; topPct: number }[]; top: number } {
  const { top, ticks } = niceTicks(max, { integer });
  const html = renderToStaticMarkup(<ColumnChart columns={columns} top={top} ticks={ticks} tickText={String} height={150} label="chart" />);
  const bars = [...html.matchAll(/<div class="cc-bar" style="height:([\d.e-]+)%">(.*?)<\/div>/g)].map((m) => ({
    heightPct: Number(m[1]),
    grows: [...m[2]!.matchAll(/flex-grow:([\d.e-]+)/g)].map((g) => Number(g[1])),
  }));
  const tickMarks = [...html.matchAll(/<span class="cc-t[^"]*" style="top:([\d.e-]+)%"><i>([^<]*)<\/i>/g)].map((m) => ({ value: m[2]!, topPct: Number(m[1]) }));
  return { bars, ticks: tickMarks, top };
}
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);

describe("ColumnChart — geometry against the axis", () => {
  it("fractional (dollars): a $0.18 day reaches 0.18 on the axis, its one segment fills the whole bar", () => {
    const { bars, top } = render([col("a", [spend(0.18)]), col("b", [spend(0.05)]), col("c", [spend(0)])], 0.18);
    expect(top).toBe(0.2);
    expect(bars).toHaveLength(3);
    expect((bars[0]!.heightPct / 100) * top).toBeCloseTo(0.18, 10);
    expect((bars[1]!.heightPct / 100) * top).toBeCloseTo(0.05, 10);
    expect(bars[2]!.heightPct).toBe(0);
    for (const b of bars.filter((x) => x.grows.length > 0)) expect(sum(b.grows)).toBeCloseTo(1, 10);
  });

  it("fractional, several segments below 1: the segments still share the whole bar, in proportion", () => {
    const parts: ChartPart[] = [
      { mark: "mk-q", name: "quoted", value: 0.03, text: "" },
      { mark: "mk-e", name: "escalated", value: 0.01, text: "" },
    ];
    const { bars, top } = render([col("a", parts)], 0.04);
    expect((bars[0]!.heightPct / 100) * top).toBeCloseTo(0.04, 10);
    expect(bars[0]!.grows[0]! / bars[0]!.grows[1]!).toBeCloseTo(3, 10);
    expect(sum(bars[0]!.grows)).toBeCloseTo(1, 10);
  });

  it("integer (requests): 5 quoted + 1 escalated reaches 6 on a 0–8 axis, split 5 : 1, a zero part drawn nowhere", () => {
    const parts: ChartPart[] = [
      { mark: "mk-q", name: "quoted", value: 5, text: "5" },
      { mark: "mk-e", name: "escalated", value: 1, text: "1" },
      { mark: "mk-o", name: "other", value: 0, text: "0" },
    ];
    const { bars, top, ticks } = render([col("a", parts), col("b", [{ mark: "mk-q", name: "quoted", value: 7, text: "7" }])], 7, true);
    expect(top).toBe(8);
    expect(bars[0]!.heightPct).toBe(75);
    expect(bars[0]!.grows).toHaveLength(2);
    expect(bars[0]!.grows[0]! / bars[0]!.grows[1]!).toBeCloseTo(5, 10);
    expect(sum(bars[0]!.grows)).toBeCloseTo(1, 10);
    expect(bars[1]!.heightPct).toBe(87.5);
    // the ticks sit where their values are: a bar of value v ends where the tick for v would be
    expect(ticks.map((t) => [t.value, t.topPct])).toEqual([["0", 100], ["2", 75], ["4", 50], ["6", 25], ["8", 0]]);
    expect(100 - bars[0]!.heightPct).toBe(ticks.find((t) => t.value === "6")!.topPct);
  });
});
