"use client";

import { useState } from "react";
import { activationState, type ActivationFacts, type IssueGroup } from "../../src/lib/rates";
import { activateImportAction } from "../actions";
import { IssueBody } from "./RateParts";
import { SubmitButton } from "./SubmitButton";

/**
 * The reviewer's activation: one "I acknowledge" checkbox per warning code (what activate_rate_import
 * requires), the end date for an open-ended (UFN) validity, and Activate — enabled only when the shared
 * activation rule (src/lib/rates.ts activationState) allows it. The server action re-runs that rule on
 * a fresh read and the RPC enforces it again, so this panel only explains; it never decides.
 */
export function ActivatePanel({ facts, warnings }: { facts: ActivationFacts; warnings: IssueGroup[] }) {
  const [acked, setAcked] = useState<string[]>([]);
  const [validTo, setValidTo] = useState("");
  const state = activationState(facts, acked, validTo || null);
  const ufnOnly = state.needs_end_date && facts.blocking_codes.every((c) => c === "INGEST_UFN");
  const toggle = (code: string, on: boolean) => setAcked((prev) => (on ? [...new Set([...prev, code])] : prev.filter((c) => c !== code)));

  return (
    <form action={activateImportAction} className="review">
      <input type="hidden" name="importId" value={facts.import_id} />

      {warnings.length > 0 ? (
        <>
          <div className="sectlabel">Warnings — acknowledge each before activating ({warnings.length})</div>
          <div className="issues">
            {warnings.map((g) => (
              <div className={`issue warn ${acked.includes(g.code) ? "acked" : ""}`} key={g.code}>
                <label className="ack">
                  <input
                    type="checkbox"
                    name="ack"
                    value={g.code}
                    checked={acked.includes(g.code)}
                    onChange={(e) => toggle(g.code, e.target.checked)}
                  />
                  <span>I acknowledge</span>
                </label>
                <IssueBody group={g} />
              </div>
            ))}
          </div>
        </>
      ) : null}

      {ufnOnly && state.end_date_bounds ? (
        <div className="enddate">
          <label htmlFor="valid_to">End date for the &ldquo;until further notice&rdquo; validity</label>
          <input
            id="valid_to"
            type="date"
            name="valid_to"
            required
            min={state.end_date_bounds.min}
            max={state.end_date_bounds.max}
            value={validTo}
            onChange={(e) => setValidTo(e.target.value)}
          />
          <span className="hint">
            Between {state.end_date_bounds.min} and {state.end_date_bounds.max} — at most 400 days after the start. It is
            stored as yours and replaces every tariff&apos;s end date in this import.
          </span>
        </div>
      ) : null}

      <div className="actions">
        <SubmitButton className="btn primary" disabled={!state.allowed}>
          ✓ Activate import
        </SubmitButton>
        {state.allowed ? <span className="hint">Activating supersedes the active snapshots listed above: a same-id one from its tariff&apos;s start date, a retired one from this import&apos;s earliest start.</span> : null}
      </div>
      {state.reasons.length > 0 ? (
        <ul className="reasons" aria-live="polite">
          {state.reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      ) : null}
    </form>
  );
}
