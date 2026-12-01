import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "../../lib/supabase/server";
import { sinceLabel } from "../../src/lib/customers";
import { navCountsForTenant } from "../../src/lib/dashboard";
import { dayMonthYear } from "../../src/lib/fields";
import { initials } from "../../src/lib/nav";
import { canManageTeam, readRole, ROLE_LABEL, ROLE_SUMMARY, ROLES } from "../../src/lib/roles";
import { BLOCKED_REASON, linkExpired, memberActions, readTeam, type Team } from "../../src/lib/team";
import { AppShell } from "../components/AppShell";
import { Icon } from "../components/Icon";
import { InviteForm, RoleForm, TeamActionButton, TeamStatus } from "../components/team/TeamForms";

export const dynamic = "force-dynamic";

/**
 * Team (dashboard Stage 5): the company's members and their roles, read from team_overview (migration 0045 — the caller's
 * company, any role, allowlisted). An owner invites (through the invite-member Edge Function, with their own session),
 * changes roles, removes and restores members, and resends or revokes invitations; the database refuses anyone else and
 * keeps at least one owner. Reviewers and viewers see the members read-only.
 */
export default async function TeamPage() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const [counts, role] = await Promise.all([navCountsForTenant(supabase), readRole(supabase)]);
  let team: Team | null = null;
  if (role) {
    try {
      team = await readTeam(supabase);
    } catch (e) {
      console.error("team: team_overview could not be read", e);
    }
  }
  const owner = canManageTeam(role);
  const active = team?.members.filter((m) => m.removed_at === null) ?? [];
  const removed = team?.members.filter((m) => m.removed_at !== null) ?? [];
  const now = new Date();
  const subtitle = team
    ? `${active.length} ${active.length === 1 ? "member" : "members"} · ${team.owners} ${team.owners === 1 ? "owner" : "owners"}`
    : "Who works the quote desk, and what each role may do";

  return (
    <AppShell active="team" userEmail={user.email ?? ""} role={role} title="Team" subtitle={subtitle} counts={counts}>
      <TeamStatus>
        <div className="cu tm">
          {!role ? (
            <div className="state">
              <span className="state-ic" aria-hidden>
                <Icon name="lock" size={20} />
              </span>
              <h2 className="state-title">No company role</h2>
              <p>Your account is not a member of a company, or its access was removed. Ask your company&apos;s owner to invite you.</p>
            </div>
          ) : !team ? (
            <div className="state">
              <span className="state-ic" aria-hidden>
                <Icon name="alert" size={20} />
              </span>
              <h2 className="state-title">The team could not be read</h2>
              <p>Nothing is wrong with your team: the page could not load it. Reload to try again.</p>
              <a className="btn" href="/team">
                <Icon name="refresh" size={14} />
                Reload
              </a>
            </div>
          ) : (
            <>
              {owner ? (
                <section className="card tm-card" aria-labelledby="tm-inv-h">
                  <div className="tm-h">
                    <h2 id="tm-inv-h">Invite a teammate</h2>
                    <p>They get an email from your QuoteAgent with a link to join your company in the role you choose.</p>
                  </div>
                  <InviteForm expiryDays={team.limits.expiry_days} />
                </section>
              ) : (
                <p className="readonlynote">
                  <Icon name="lock" size={14} />
                  <span>
                    You see the team read-only. Only an <b>owner</b> invites people and changes roles.
                  </span>
                </p>
              )}

              <section aria-labelledby="tm-mem-h" className="tm-sec">
                <h2 id="tm-mem-h" className="tm-sh">
                  Members <span className="num">{active.length}</span>
                </h2>
                <div className="cu-tw">
                  <table className="cu-t tm-t">
                    <thead>
                      <tr>
                        <th scope="col">Member</th>
                        <th scope="col">Role</th>
                        <th scope="col">Joined</th>
                        <th scope="col">Last sign-in</th>
                        {owner ? <th scope="col"><span className="sr-only">Actions</span></th> : null}
                      </tr>
                    </thead>
                    <tbody>
                      {active.map((m) => {
                        const a = memberActions(team!, m);
                        return (
                          <tr key={m.user_id}>
                            <td className="cu-who" data-label="Member">
                              <span className="cu-link tm-who">
                                <span className="cu-av" aria-hidden>
                                  {initials(m.name ?? m.email)}
                                </span>
                                <span className="cu-id">
                                  <b>{m.name ?? m.email}</b>
                                  <small>
                                    {m.name ? `${m.email} · ` : ""}
                                    {m.you ? "You" : ROLE_LABEL[m.role]}
                                  </small>
                                </span>
                              </span>
                            </td>
                            <td data-label="Role">
                              {owner ? (
                                <RoleForm userId={m.user_id} email={m.email} current={m.role} actions={a} />
                              ) : (
                                <span className={`tg ${m.role === "owner" ? "acc" : "pl"}`}>{ROLE_LABEL[m.role]}</span>
                              )}
                            </td>
                            <td data-label="Joined" className="tm-when">
                              {dayMonthYear(m.joined_at)}
                              {m.joined_known ? null : <small title="This member joined before invitations were recorded: the date is when their account was created.">account created</small>}
                            </td>
                            <td data-label="Last sign-in" className="tm-when">
                              {m.last_sign_in_at ? sinceLabel(m.last_sign_in_at, now) : <span className="muted">Not recorded</span>}
                            </td>
                            {owner ? (
                              <td data-label="" className="tm-acts">
                                <TeamActionButton
                                  op="remove"
                                  id={m.user_id}
                                  label={m.you ? "Leave the team" : "Remove"}
                                  tone="danger"
                                  disabledReason={a.remove === "last_owner" ? "Only owner" : null}
                                  confirmText={m.you
                                    ? "Remove yourself from this company? You lose access at once; another owner can restore you."
                                    : `Remove ${m.email}? They lose access at once and are signed out everywhere. You can restore them later.`}
                                />
                              </td>
                            ) : null}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {owner && team.owners === 1 ? <p className="tm-note">{BLOCKED_REASON.last_owner} A company always keeps at least one owner.</p> : null}
              </section>

              {owner && team.invitations ? (
                <section aria-labelledby="tm-pend-h" className="tm-sec">
                  <h2 id="tm-pend-h" className="tm-sh">
                    Pending invitations <span className="num">{team.invitations.length}</span>
                  </h2>
                  {team.invitations.length === 0 ? (
                    <p className="tm-empty">No invitation is waiting. Invite a teammate above; it shows here until they accept it.</p>
                  ) : (
                    <div className="cu-tw">
                      <table className="cu-t tm-t">
                        <thead>
                          <tr>
                            <th scope="col">Invited</th>
                            <th scope="col">Role</th>
                            <th scope="col">Invited by</th>
                            <th scope="col">Expires</th>
                            <th scope="col"><span className="sr-only">Actions</span></th>
                          </tr>
                        </thead>
                        <tbody>
                          {team.invitations.map((i) => (
                            <tr key={i.id}>
                              <td className="cu-who" data-label="Invited">
                                <span className="cu-link tm-who">
                                  <span className="cu-av tm-pending" aria-hidden>
                                    <Icon name="mail" size={15} />
                                  </span>
                                  <span className="cu-id">
                                    <b>{i.email}</b>
                                    <small>
                                      sent {sinceLabel(i.last_sent_at, now)}
                                      {i.send_count > 1 ? ` · ${i.send_count} times` : ""}
                                    </small>
                                  </span>
                                </span>
                              </td>
                              <td data-label="Role">
                                <span className="tg pl">{ROLE_LABEL[i.role]}</span>
                              </td>
                              <td data-label="Invited by" className="tm-when">{i.invited_by_email ?? <span className="muted">Not recorded</span>}</td>
                              <td data-label="Expires" className="tm-when">
                                {i.state === "expired" ? (
                                  <span className="tg wrn">Expired</span>
                                ) : (
                                  <>
                                    {dayMonthYear(i.expires_at)}
                                    {linkExpired(i.last_sent_at, now) ? <small className="tm-stale">Emailed link expired — resend</small> : null}
                                  </>
                                )}
                              </td>
                              <td data-label="" className="tm-acts">
                                {i.state === "pending" ? <TeamActionButton op="resend" id={i.id} label="Resend" /> : null}
                                {i.state === "pending" ? (
                                  <TeamActionButton op="revoke" id={i.id} label="Revoke" tone="danger" confirmText={`Revoke the invitation to ${i.email}? The link in their email stops working.`} />
                                ) : (
                                  <span className="tm-why">Invite them again above</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              ) : null}

              {owner && removed.length > 0 ? (
                <section aria-labelledby="tm-rem-h" className="tm-sec">
                  <h2 id="tm-rem-h" className="tm-sh">
                    Removed <span className="num">{removed.length}</span>
                  </h2>
                  <ul className="tm-removed">
                    {removed.map((m) => (
                      <li key={m.user_id}>
                        <span className="cu-id">
                          <b>{m.email}</b>
                          <small>
                            {ROLE_LABEL[m.role]} · removed {sinceLabel(m.removed_at!, now)}
                          </small>
                        </span>
                        <TeamActionButton op="restore" id={m.user_id} label="Restore access" />
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              <details className="cu-how">
                <summary>
                  What each role may do
                  <Icon name="down" size={14} />
                </summary>
                <ul>
                  {ROLES.map((r) => (
                    <li key={r}>
                      <b>{ROLE_LABEL[r]}</b> — {ROLE_SUMMARY[r]}.
                    </li>
                  ))}
                  <li>
                    A role change applies from the member&apos;s next page. A removed member loses access at once — every page and every live
                    update refuses them — and can be restored later with the role they had.
                  </li>
                </ul>
              </details>
            </>
          )}
        </div>
      </TeamStatus>
    </AppShell>
  );
}
