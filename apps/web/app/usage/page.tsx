import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "../../lib/supabase/server";
import { listUsageForTenant, modelSteps } from "../../src/lib/usage";
import { navCountsForTenant } from "../../src/lib/dashboard";
import { stampUtc } from "../../src/lib/rate-display";
import { readRole } from "../../src/lib/roles";
import { AppShell } from "../components/AppShell";
import { Icon } from "../components/Icon";

export const dynamic = "force-dynamic";

const usd = (n: number) => `$${n.toFixed(4)}`;
const fmt = (n: number) => n.toLocaleString("en-US");
const EVENT: Record<string, { cls: string; text: string }> = {
  quote: { cls: "acc", text: "Quoted" },
  escalate: { cls: "wrn", text: "Escalated" },
};

/** Tokens and estimated model cost per agent run (audit log, RLS-scoped) with the tenant's totals (usage_summary). */
export default async function UsagePage() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  // RLS scopes audit_log to the caller's tenant (AC-5 model) — no manual filter. Totals come from the
  // usage_summary() RPC over every run; the table below shows only the latest runs.
  const [usage, counts, role] = await Promise.all([listUsageForTenant(supabase), navCountsForTenant(supabase), readRole(supabase)]);
  const t = usage.totals;

  return (
    <AppShell active="usage" userEmail={user.email ?? ""} role={role} title="Usage & cost" subtitle="Tokens and estimated model cost per agent run, from the audit log." counts={counts}>
      <div className="pg">
        <section className="kpis" aria-label="Totals over every run">
          <div className="kpi">
            <span className="kpi-l">Agent runs</span>
            <b className="kpi-total num">{fmt(t.runs)}</b>
            <span className="kpi-s">every run recorded</span>
          </div>
          <div className="kpi">
            <span className="kpi-l">Input tokens</span>
            <b className="kpi-total num">{fmt(t.input_tokens)}</b>
            <span className="kpi-s">{t.runs > 0 ? `${fmt(Math.round(t.input_tokens / t.runs))} per run on average` : "—"}</span>
          </div>
          <div className="kpi">
            <span className="kpi-l">Output tokens</span>
            <b className="kpi-total num">{fmt(t.output_tokens)}</b>
            <span className="kpi-s">{t.runs > 0 ? `${fmt(Math.round(t.output_tokens / t.runs))} per run on average` : "—"}</span>
          </div>
          <div className="kpi acc">
            <span className="kpi-l">Estimated cost</span>
            <b className="kpi-total num">{usd(t.est_cost_usd)}</b>
            <span className="kpi-s">placeholder prices — directional, not billing</span>
          </div>
        </section>

        <div className="pg-sh">
          <h2>Latest runs</h2>
          {t.runs > usage.rows.length ? (
            <span className="pg-note">
              the latest {fmt(usage.rows.length)} of {fmt(t.runs)} — the totals cover every run
            </span>
          ) : null}
        </div>
        {usage.rows.length === 0 ? (
          <div className="state">
            <span className="state-ic" aria-hidden>
              <Icon name="bars" size={20} />
            </span>
            <h2 className="state-title">No usage recorded yet</h2>
            <p>Each agent run writes its model, tokens and estimated cost here once it quotes or escalates a request.</p>
          </div>
        ) : (
          <div className="tbl-w">
            <table className="tbl usage2">
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Outcome</th>
                  <th scope="col">Model calls</th>
                  <th scope="col" className="num">
                    Input
                  </th>
                  <th scope="col" className="num">
                    Output
                  </th>
                  <th scope="col" className="num">
                    Est. cost
                  </th>
                </tr>
              </thead>
              <tbody>
                {usage.rows.map((r) => {
                  const ev = EVENT[r.event] ?? { cls: "pl", text: r.event };
                  return (
                    <tr key={r.id}>
                      <td className="nowrap" data-label="When">
                        {stampUtc(r.created_at)}
                      </td>
                      <td data-label="Outcome">
                        <span className={`tg ${ev.cls}`}>{ev.text}</span>
                      </td>
                      <td data-label="Model calls">
                        <span className="steps">
                          {modelSteps(r.model).map((s, i) => (
                            <span key={i} className="step">
                              {s.step ? <em>{s.step}</em> : null}
                              <span className="mono">{s.model}</span>
                            </span>
                          ))}
                        </span>
                      </td>
                      <td className="num" data-label="Input">
                        {fmt(r.input_tokens)}
                      </td>
                      <td className="num" data-label="Output">
                        {fmt(r.output_tokens)}
                      </td>
                      <td className="num" data-label="Est. cost">
                        {usd(r.est_cost_usd)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="pg-foot">Estimated cost uses placeholder per-token prices (ASSUMPTIONS E3) — directional, not billing.</p>
      </div>
    </AppShell>
  );
}
