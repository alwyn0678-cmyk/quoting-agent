/**
 * The shell's agent status, from recorded facts only: the time of the tenant's latest agent run (its usage row in
 * audit_log — event 'quote' or 'escalate', written by persist_run_outcome). Nothing here claims the agent is
 * "online": the browser cannot know that, only when the agent last recorded a run.
 */
import { dayMonthYear, stamp } from "./fields";

export interface AgentActivity {
  label: string;
  /** recent: a run within 15 minutes; idle: older; none: no run recorded. */
  tone: "recent" | "idle" | "none";
  title: string;
}

const RECENT_MS = 15 * 60_000;

export function agentActivity(lastRunAt: string | null, now: Date): AgentActivity {
  const at = lastRunAt ? new Date(lastRunAt) : null;
  if (!at || Number.isNaN(at.getTime())) {
    return { label: "No agent activity recorded yet", tone: "none", title: "No run of the agent is recorded for your company." };
  }
  const ms = Math.max(0, now.getTime() - at.getTime());
  const min = Math.floor(ms / 60_000);
  const label =
    min < 1 ? "Last run just now" : min < 60 ? `Last run ${min} min ago` : min < 24 * 60 ? `Last run ${Math.floor(min / 60)} h ago` : `Last run ${dayMonthYear(lastRunAt!)}`;
  return { label, tone: ms < RECENT_MS ? "recent" : "idle", title: `The agent's last recorded run: ${stamp(lastRunAt!)}` };
}

/** The narrow slice of a Supabase client this reads with (structural, like dashboard.ts). */
export interface ActivityReader {
  from(table: string): {
    select(columns: string): {
      filter(column: string, op: string, value: string): {
        order(column: string, o: { ascending: boolean }): { range(from: number, to: number): PromiseLike<{ data: unknown; error: unknown }> };
      };
    };
  };
}

/** The caller's tenant's latest run time (RLS scopes audit_log to the tenant); null when none is recorded. */
export async function readLastRunAt(client: ActivityReader): Promise<string | null> {
  const { data, error } = await client.from("audit_log").select("created_at").filter("event", "in", "(quote,escalate)").order("created_at", { ascending: false }).range(0, 0);
  if (error) throw error;
  const at = (data as { created_at?: unknown }[] | null)?.[0]?.created_at;
  return typeof at === "string" ? at : null;
}
