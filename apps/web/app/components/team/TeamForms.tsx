"use client";

import { createContext, useContext, useEffect, useId, useState, type ReactNode } from "react";
import { inviteAction, teamAction, type TeamFormState } from "../../actions";
import { ROLE_LABEL, ROLE_SUMMARY, ROLES, type Role } from "../../../src/lib/roles";
import { BLOCKED_REASON, type MemberActions } from "../../../src/lib/team";
import { Icon } from "../Icon";
import { SubmitButton } from "../SubmitButton";

const IDLE: TeamFormState = { status: "idle" };
type Report = (s: TeamFormState) => void;
const TeamReport = createContext<Report>(() => {});

/**
 * The Team page's one status region (role=status, polite): the outcome of the last act, kept here — above the tables —
 * so it survives the act's own row moving away (a removed member moves to "Removed", a revoked invitation leaves the
 * list). It clears after 8 s. The forms' inline outcomes are visual only, so nothing is announced twice.
 */
export function TeamStatus({ children }: { children: ReactNode }) {
  const [s, setS] = useState<TeamFormState>(IDLE);
  useEffect(() => {
    if (s.status === "idle") return;
    const t = setTimeout(() => setS(IDLE), 8_000);
    return () => clearTimeout(t);
  }, [s]);
  return (
    <TeamReport.Provider value={setS}>
      {children}
      <div className={`tm-status${s.status === "refused" ? " refused" : ""}`} role="status" aria-live="polite">
        {s.status === "idle" ? null : (
          <>
            <Icon name={s.status === "ok" ? "check" : "alert"} size={14} />
            <span>{s.message}</span>
          </>
        )}
      </div>
    </TeamReport.Provider>
  );
}

/** Run a team server action, keep its outcome beside the form and in the page's status region. */
function useTeamAct(act: (prev: TeamFormState, fd: FormData) => Promise<TeamFormState>) {
  const report = useContext(TeamReport);
  const [state, setState] = useState<TeamFormState>(IDLE);
  const run = async (fd: FormData) => {
    const r = await act(IDLE, fd);
    setState(r);
    report(r);
  };
  return [state, run] as const;
}

/** One sentence after an act, beside the form that did it (visual: the page's status region announces it). */
function Outcome({ state, id }: { state: TeamFormState; id?: string }) {
  if (state.status === "idle") return null;
  return (
    <span id={id} key={state.at} className={`tm-out ${state.status}`}>
      <Icon name={state.status === "ok" ? "check" : "alert"} size={13} />
      {state.message}
    </span>
  );
}

/**
 * Invite a teammate (owners only — the page shows it to them, and the database refuses anyone else). The server action
 * calls the invite-member Edge Function with the owner's own session; the address is judged by the database.
 */
export function InviteForm({ expiryDays }: { expiryDays: number }) {
  const [state, run] = useTeamAct(inviteAction);
  const [role, setRole] = useState<Role>("reviewer");
  const ids = { email: useId(), role: useId(), out: useId(), hint: useId() };
  return (
    <form action={run} className="tm-invite" aria-describedby={ids.hint}>
      <div className="tm-field grow">
        <label htmlFor={ids.email}>Work email</label>
        <input id={ids.email} name="email" type="email" required maxLength={254} autoComplete="off" spellCheck={false} placeholder="name@company.example"
               aria-describedby={state.status === "idle" ? undefined : ids.out} aria-invalid={state.status === "refused" ? true : undefined} />
      </div>
      <div className="tm-field">
        <label htmlFor={ids.role}>Role</label>
        <select id={ids.role} name="role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABEL[r]}
            </option>
          ))}
        </select>
      </div>
      <SubmitButton className="btn primary tm-send">
        <Icon name="send" size={14} />
        Send invitation
      </SubmitButton>
      <p className="tm-hint" id={ids.hint}>
        <b>{ROLE_LABEL[role]}:</b> {ROLE_SUMMARY[role].toLowerCase()}. The email&apos;s link works once and expires within a day; Resend sends a
        fresh one while the invitation is open ({expiryDays} days).
      </p>
      <Outcome state={state} id={ids.out} />
    </form>
  );
}

/** A member's role: the three roles, each disabled with the database's reason when it would be refused. */
export function RoleForm({ userId, email, current, actions }: { userId: string; email: string; current: Role; actions: MemberActions }) {
  const [state, run] = useTeamAct(teamAction);
  const [role, setRole] = useState<Role>(current);
  const id = useId();
  const blocked = actions.roles.find((r) => r.disabled === "last_owner") ? BLOCKED_REASON.last_owner : null;
  return (
    <form action={run} className="tm-role">
      <input type="hidden" name="op" value="role" />
      <input type="hidden" name="id" value={userId} />
      <label htmlFor={id} className="sr-only">
        Role of {email}
      </label>
      <select id={id} name="role" value={role} onChange={(e) => setRole(e.target.value as Role)} title={blocked ?? undefined}>
        {actions.roles.map((r) => (
          <option key={r.role} value={r.role} disabled={r.disabled !== null && r.disabled !== "current"}>
            {ROLE_LABEL[r.role]}
            {r.disabled === "last_owner" ? " — needs another owner first" : ""}
          </option>
        ))}
      </select>
      {role !== current ? <SubmitButton className="btn small primary">Save</SubmitButton> : null}
      <Outcome state={state} />
    </form>
  );
}

/** Remove, restore, resend or revoke — one button, a confirmation where it takes access away. */
export function TeamActionButton({ op, id, label, confirmText, tone = "plain", disabledReason }: {
  op: "remove" | "restore" | "resend" | "revoke";
  id: string;
  label: string;
  confirmText?: string;
  tone?: "plain" | "danger";
  disabledReason?: string | null;
}) {
  const [state, run] = useTeamAct(teamAction);
  return (
    <form
      action={run}
      className="tm-act"
      onSubmit={(e) => {
        if (confirmText && !window.confirm(confirmText)) e.preventDefault();
      }}
    >
      <input type="hidden" name="op" value={op} />
      <input type="hidden" name="id" value={id} />
      <SubmitButton className={`btn small${tone === "danger" ? " tm-danger" : ""}`} disabled={Boolean(disabledReason)}>
        {label}
      </SubmitButton>
      {disabledReason ? <span className="tm-why">{disabledReason}</span> : null}
      <Outcome state={state} />
    </form>
  );
}
