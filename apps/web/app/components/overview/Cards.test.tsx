import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { parseOverview, type Overview } from "../../../src/lib/overview";
import { overviewSample } from "../../../src/lib/overview.fixture";
import { AboutCard, KpiRow, OutcomeCard, RequestsCard, SpendCard } from "./Cards";
import { kpiTiles } from "../../../src/lib/overview";

const overview = (edit?: (x: Record<string, unknown>) => void): Overview => {
  const x = overviewSample();
  edit?.(x);
  return parseOverview(x)!;
};
/** Visible text, tags stripped and entities decoded enough for the assertions. */
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

describe("Overview cards", () => {
  it("the outcome bar runs run error · quoted · escalated · in progress (danger never beside amber), its parts sharing the whole bar", () => {
    const html = renderToStaticMarkup(<OutcomeCard o={overview()} />);
    const parts = [...html.matchAll(/<i class="sb-p (mk-[a-z]+)" style="flex-grow:([\d.e-]+)"/g)];
    expect(parts.map((m) => m[1])).toEqual(["mk-x", "mk-q", "mk-e", "mk-o"]);
    expect(parts.reduce((s, m) => s + Number(m[2]), 0)).toBeCloseTo(1, 10);
  });

  it("two denominators, each named: the card's shares are of all received; the KPI's quote rate is of decided requests", () => {
    expect(textOf(renderToStaticMarkup(<OutcomeCard o={overview()} />))).toContain("Shares of all 10 requests received in the last 7 days");
    const kpis = textOf(renderToStaticMarkup(<KpiRow tiles={kpiTiles(overview())} days={7} />));
    expect(kpis).toContain("Quote rate 63%");
    expect(kpis).toContain("of decided requests · 5 quoted, 3 escalated");
  });

  it("days are named in the company's time zone, and the comparison counts only what had happened by the earlier period's end", () => {
    const about = textOf(renderToStaticMarkup(<AboutCard o={overview()} />));
    expect(about).toContain("Calendar days in Europe/Amsterdam");
    expect(about).toContain("counting only what had happened by the end of that span");
    expect(about).toContain("As of 29 Nov 2026, 15:00 (Europe/Amsterdam)");
    expect(textOf(renderToStaticMarkup(<RequestsCard o={overview()} />))).toContain("days in Europe/Amsterdam");
    expect(textOf(renderToStaticMarkup(<SpendCard o={overview()} />))).toContain("November so far (Europe/Amsterdam)");
  });

  it("the spend chart's tick labels equal their values at a cent scale ($0.18 highest day: $0, $0.05 … $0.20)", () => {
    const o = overview((x) => {
      const sp = x.spend as { by_day: Record<string, unknown>[]; caps: unknown };
      sp.by_day[3]!.usd = 0.18;
      sp.caps = { daily_usd: null, monthly_usd: null };
    });
    const ticks = [...renderToStaticMarkup(<SpendCard o={o} />).matchAll(/<span class="cc-t[^"]*" style="top:[^"]*"><i>([^<]*)<\/i>/g)].map((m) => m[1]);
    expect(ticks).toEqual(["$0", "$0.05", "$0.10", "$0.15", "$0.20"]);
  });
});
