import { describe, expect, it } from "vitest";
import { LIVE, refreshDelay } from "./live.js";

describe("live refresh — instant on the review pages, calm on the Overview", () => {
  it("the review pages refresh on every change, with a 10 s safety net; the Overview at most every 30 s", () => {
    expect(LIVE.instant).toEqual({ minMs: 0, safetyMs: 10_000, onlyVisible: false });
    expect(LIVE.calm).toEqual({ minMs: 30_000, safetyMs: 30_000, onlyVisible: true });
  });

  it("a change refreshes at once when the last refresh is old enough, else at the earliest allowed moment", () => {
    expect(refreshDelay({ now: 100_000, last: 0, visible: true, mode: LIVE.calm })).toBe(0);
    expect(refreshDelay({ now: 100_000, last: 90_000, visible: true, mode: LIVE.calm })).toBe(20_000);
    expect(refreshDelay({ now: 100_000, last: 99_000, visible: true, mode: LIVE.instant })).toBe(0);
  });

  it("the Overview does not refresh while its tab is hidden (null: wait until it is visible)", () => {
    expect(refreshDelay({ now: 100_000, last: 0, visible: false, mode: LIVE.calm })).toBeNull();
    expect(refreshDelay({ now: 100_000, last: 0, visible: false, mode: LIVE.instant })).toBe(0);
  });
});
