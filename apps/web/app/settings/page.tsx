import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "../../lib/supabase/server";
import { navCountsForTenant } from "../../src/lib/dashboard";
import { readSettingsView } from "../../src/lib/settings";
import { canEditSettings, readRole, ROLE_LABEL, ROLE_SUMMARY } from "../../src/lib/roles";
import { utc } from "../../src/lib/format";
import { timeZoneOptions } from "../../src/lib/time-zone";
import { AppShell } from "../components/AppShell";
import { SettingsForm } from "../components/SettingsForm";

export const dynamic = "force-dynamic";

/**
 * Company settings (P3a-1): what the next quote run prices and replies with. Every role reads them (RLS); only
 * the owner edits — the form is read-only for anyone else, and update_company_settings refuses anyone else
 * anyway (QA403). The history (each version, who saved it, what it changed) is for owners and reviewers (RLS).
 */
export default async function SettingsPage() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const [view, counts, role] = await Promise.all([readSettingsView(supabase), navCountsForTenant(supabase), readRole(supabase)]);
  const editable = canEditSettings(role);

  return (
    <AppShell
      active="settings"
      userEmail={user.email ?? ""}
      role={role}
      title="Company settings"
      subtitle={view ? `Version ${view.version} · last changed by ${view.updated_by} · ${utc(view.updated_at)}` : "No settings yet"}
      counts={counts}
    >
      <div className="settingswrap">
        {!view ? (
          <div className="empty">This company has no settings yet — the operator creates them (docs/setup/p3a-deploy.md).</div>
        ) : (
          <>
            {!editable ? (
              <div className="readonlynote">
                Read-only — only the owner changes these settings. Your role: <b>{role ? ROLE_LABEL[role] : "none"}</b>
                {role ? ` (${ROLE_SUMMARY[role].toLowerCase()}).` : "."}
              </div>
            ) : null}
            <SettingsForm doc={view.doc} version={view.version} editable={editable} zones={timeZoneOptions()} />

            <section className="sgroup history">
              <h2>History</h2>
              {role === "viewer" || role === null ? (
                <p className="hint">The change history is visible to owners and reviewers.</p>
              ) : view.history.length === 0 ? (
                <p className="hint">No versions recorded.</p>
              ) : (
                <div className="tablewrap">
                  <table className="rt historytable">
                    <thead>
                      <tr>
                        <th className="num">Version</th>
                        <th>Saved</th>
                        <th>By</th>
                        <th>Changed</th>
                      </tr>
                    </thead>
                    <tbody>
                      {view.history.map((h) => (
                        <tr key={h.version} className={h.version === view.version ? "current" : undefined}>
                          <td className="num" data-label="Version">
                            v{h.version}
                            {h.version === view.version ? <span className="chip sent">current</span> : null}
                          </td>
                          <td className="nowrap" data-label="Saved">{utc(h.changed_at)}</td>
                          <td data-label="By">{h.changed_by}</td>
                          <td data-label="Changed">{h.changes.length === 0 ? <span className="muted">nothing</span> : h.changes.join(", ")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </AppShell>
  );
}
