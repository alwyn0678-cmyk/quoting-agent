import { describe, it, expect } from "vitest";
import { agentActivity, readLastRunAt, type ActivityReader } from "./agent.js";

describe("shell — the agent's status, from recorded runs only", () => {
  const now = new Date("2026-11-29T09:00:00Z");
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();

  it("no recorded run: says so — never 'online'", () => {
    expect(agentActivity(null, now)).toEqual({ label: "No agent activity recorded yet", tone: "none", title: "No run of the agent is recorded for your company." });
  });

  it("the time since the last recorded run, in words; recent within 15 minutes", () => {
    expect(agentActivity(ago(20_000), now)).toMatchObject({ label: "Last run just now", tone: "recent" });
    expect(agentActivity(ago(4 * 60_000), now)).toMatchObject({ label: "Last run 4 min ago", tone: "recent" });
    expect(agentActivity(ago(15 * 60_000), now)).toMatchObject({ label: "Last run 15 min ago", tone: "idle" });
    expect(agentActivity(ago(3 * 3600_000 + 5 * 60_000), now)).toMatchObject({ label: "Last run 3 h ago", tone: "idle" });
    expect(agentActivity(ago(3 * 86400_000), now)).toMatchObject({ label: "Last run 26 Nov 2026", tone: "idle" });
    expect(agentActivity(ago(4 * 60_000), now).title).toBe("The agent's last recorded run: 29 Nov 2026, 08:56 UTC");
  });

  it("a clock that runs behind the record reads as just now, never a negative time; an unreadable time as none", () => {
    expect(agentActivity(new Date(now.getTime() + 60_000).toISOString(), now)).toMatchObject({ label: "Last run just now" });
    expect(agentActivity("not a date", now).tone).toBe("none");
  });

  it("reads the latest run row (quote or escalate) through RLS; none is null; an error is thrown", async () => {
    let calls: unknown[][] = [];
    const reader = (data: unknown, error: unknown = null): ActivityReader => ({
      from(t) {
        calls = [["from", t]];
        const q = {
          select: (c: string) => (calls.push(["select", c]), q),
          filter: (c: string, op: string, v: string) => (calls.push(["filter", c, op, v]), q),
          order: (c: string, o: unknown) => (calls.push(["order", c, o]), q),
          range: (a: number, b: number) => (calls.push(["range", a, b]), Promise.resolve({ data, error })),
        };
        return q;
      },
    });
    expect(await readLastRunAt(reader([{ created_at: "2026-11-29T08:56:00Z" }]))).toBe("2026-11-29T08:56:00Z");
    expect(calls).toEqual([
      ["from", "audit_log"],
      ["select", "created_at"],
      ["filter", "event", "in", "(quote,escalate)"],
      ["order", "created_at", { ascending: false }],
      ["range", 0, 0],
    ]);
    expect(await readLastRunAt(reader([]))).toBeNull();
    await expect(readLastRunAt(reader(null, new Error("x")))).rejects.toThrow("x");
  });
});
