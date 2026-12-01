"use client";

import { startTransition, useActionState, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  baseAfterSave, blankCarrierLabel, blankFuelSource, staleNotice, blankMarginRule, MAX_CARRIER_LABELS, CATEGORIES, CATEGORY_LABEL, CATEGORY_SHORT, KIND_HINT, CURRENCIES, docFromDraft, draftFromDoc, FUEL_SOURCE_LABEL, FUEL_SOURCES,
  ALERT_DAYS_MAX, ALERT_HOURS_MAX, KIND_LABEL, KINDS, LANGUAGE_LABEL, LANGUAGES, MAX_FUEL_SERIES, MAX_MARGIN_RULES, MODES, TERMS_MAX,
  type CompanySettingsDoc, type FieldErrors, type MarginRuleDraft, type SettingsDraft, type SettingsFormState,
} from "../../src/lib/settings";
import { clockIn, COMMON_TIME_ZONES, isTimeZone } from "../../src/lib/time-zone";
import { isDirty, savedAfter } from "../../src/lib/unsaved";
import { saveSettingsAction } from "../actions";
import { useUnsavedGuard } from "./UnsavedGuard";

const has = (k: string): k is (typeof KINDS)[number] => (KINDS as readonly string[]).includes(k);

/**
 * The company settings form (P3a-1). Every input edits one SettingsDraft; on Save the shared rule (docFromDraft)
 * runs here first — a wrong field is named under it and nothing is sent — and again in the server action, which
 * calls update_company_settings (the database checks the owner's role, the version and the shape). Not the
 * owner: the same form, every input disabled, no Save. Submitted with onSubmit (not the form's action prop) so
 * React never resets the inputs: a refused save keeps the owner's edits on screen.
 */
export function SettingsForm({ doc, version, editable, zones }: { doc: CompanySettingsDoc; version: number; editable: boolean; zones: string[] }) {
  const [draft, setDraft] = useState<SettingsDraft>(() => draftFromDoc(doc));
  // the version the draft is based on: a save names it, so another owner's save in between is refused (QA409),
  // never overwritten; it moves only with this form's own successful save (`version` is the live one)
  const [base, setBase] = useState(version);
  const [state, dispatch, pending] = useActionState<SettingsFormState, FormData>(saveSettingsAction, { status: "idle" });
  useEffect(() => setBase((b) => baseAfterSave(b, state)), [state]);
  const current = baseAfterSave(base, state); // this render already knows a save that just succeeded
  const stale = editable ? staleNotice(current, version) : null;
  const [local, setLocal] = useState<FieldErrors | null>(null);
  const errors: FieldErrors = local ?? (state.status === "invalid" ? state.errors : {});
  const message = local ? "Fix the fields marked in red — nothing was saved." : state.status === "idle" ? null : state.message;
  // unsaved edits: the palette, a link elsewhere and closing the tab all ask first (UnsavedGuard)
  const [saved, setSaved] = useState(() => JSON.stringify(draftFromDoc(doc)));
  const submitted = useRef<string | null>(null);
  useEffect(() => setSaved((s) => savedAfter(s, state, submitted.current)), [state]);
  useUnsavedGuard("settings", isDirty(JSON.stringify(draft), saved, editable));

  const set = <K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const setRule = (i: number, patch: Partial<MarginRuleDraft>) =>
    setDraft((d) => ({ ...d, margin_rules: d.margin_rules.map((r, j) => (j === i ? { ...r, ...patch } : r)) }));
  const toggle = (list: string[], x: string, on: boolean) => (on ? [...new Set([...list, x])] : list.filter((y) => y !== x));

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!editable) return;
    const checked = docFromDraft(draft);
    if (!checked.ok) {
      setLocal(checked.errors);
      return;
    }
    setLocal(null);
    const fd = new FormData();
    submitted.current = JSON.stringify(draft);
    fd.set("draft", submitted.current);
    fd.set("expected_version", String(current));
    startTransition(() => dispatch(fd));
  };

  return (
    <form className="sform" onSubmit={submit} noValidate>
      {stale ? (
        <p className="formmsg bad stale" role="status" aria-live="polite">
          {stale}
        </p>
      ) : null}
      <fieldset disabled={!editable || pending}>
        <section className="sgroup">
          <h2>Company</h2>
          <div className="fieldgrid">
            <Field
              label="Time zone"
              error={errors.time_zone}
              hint="The Overview counts its days, today and this month in this zone. Type to search; common zones come first."
            >
              <input
                list="time-zone-options"
                value={draft.time_zone}
                onChange={(e) => set("time_zone", e.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder="Europe/Amsterdam"
                aria-describedby="time-zone-now"
              />
            </Field>
            <ZoneNow zone={draft.time_zone.trim()} />
          </div>
          <datalist id="time-zone-options">
            {zones.map((z) => (
              <option key={z} value={z} label={(COMMON_TIME_ZONES as readonly string[]).includes(z) ? "Common" : undefined} />
            ))}
          </datalist>
        </section>

        <section className="sgroup" id="alerts">
          <h2>Alerts</h2>
          <p className="hint">Shown on the Overview and in the notification bell, for everyone in the company. Days follow the time zone above.</p>
          <div className="fieldgrid">
            <Field label="Rate snapshots ending within (days)" error={errors.alert_snapshot_days} hint={`An active rate whose last valid day is this close, or has passed (1–${ALERT_DAYS_MAX}).`}>
              <input inputMode="numeric" value={draft.alert_snapshot_days} onChange={(e) => set("alert_snapshot_days", e.target.value)} />
            </Field>
            <Field label="Escalations waiting at least (hours)" error={errors.alert_escalation_hours} hint={`An escalated request nobody has handled for this long (1–${ALERT_HOURS_MAX}).`}>
              <input inputMode="numeric" value={draft.alert_escalation_hours} onChange={(e) => set("alert_escalation_hours", e.target.value)} />
            </Field>
          </div>
        </section>

        <section className="sgroup">
          <h2>Quoting</h2>
          <div className="fieldgrid">
            <Field label="Quote currency" error={errors.quote_currency} hint="Every quote is stated in it.">
              <select value={draft.quote_currency} onChange={(e) => set("quote_currency", e.target.value)}>
                {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </Field>
            <Field label="Quote validity (days)" error={errors.quote_validity_days} hint="A quote is valid this long, or until its rates expire if sooner (1–90).">
              <input inputMode="numeric" value={draft.quote_validity_days} onChange={(e) => set("quote_validity_days", e.target.value)} />
            </Field>
            <Field label="Terms reference" error={errors.terms_ref} hint={`Named in every reply, e.g. "Dutch Forwarding Conditions" (at most ${TERMS_MAX} characters). Empty: none.`} wide>
              <input value={draft.terms_ref} maxLength={TERMS_MAX + 20} onChange={(e) => set("terms_ref", e.target.value)} placeholder="No terms reference" />
            </Field>
          </div>
        </section>

        <section className="sgroup">
          <h2>Replies</h2>
          <div className="fieldgrid">
            <Field group label="Reply languages" error={errors.languages} hint="Replies are written in the customer's language when it is one of these, otherwise in the default." wide>
              <div className="ticks">
                {LANGUAGES.map((l) => (
                  <label key={l} className="tick">
                    <input type="checkbox" checked={draft.languages.includes(l)} onChange={(e) => set("languages", toggle(draft.languages, l, e.target.checked))} />
                    <span>{LANGUAGE_LABEL[l]}</span>
                  </label>
                ))}
              </div>
            </Field>
            <Field label="Default language" error={errors.default_language}>
              <select value={draft.default_language} onChange={(e) => set("default_language", e.target.value)}>
                {LANGUAGES.map((l) => <option key={l} value={l}>{LANGUAGE_LABEL[l]}</option>)}
              </select>
            </Field>
            <Field group label="Name the carrier in replies" hint="Per mode, and only carriers with a name in the list below — never a tariff's own text. Sea covers FCL, LCL and barge; rail carriers are never named; replies never name a road haulier, whatever is ticked." wide>
              <div className="ticks">
                {(["sea", "air", "road"] as const).map((m) => (
                  <label key={m} className="tick">
                    <input type="checkbox" checked={draft.show_carriers[m]} onChange={(e) => set("show_carriers", { ...draft.show_carriers, [m]: e.target.checked })} />
                    <span>{m === "sea" ? "Sea" : m === "air" ? "Air" : "Road"}</span>
                  </label>
                ))}
              </div>
            </Field>
          </div>
        </section>

        <section className="sgroup">
          <h2>Carrier names</h2>
          <p className="hint">
            The name a reply prints for each carrier, written by you. A carrier is named only if it is listed here and its mode is ticked above;
            anything else stays unnamed. Carrier: exactly as your tariffs give it. Name: 1–40 letters, digits, spaces or &amp; . , &apos; ( ) -.
          </p>
          {errors.carrier_labels ? <p className="ferr">{errors.carrier_labels}</p> : null}
          {draft.carrier_labels.length === 0 ? (
            <div className="emptyrules">No carrier names — replies name no carrier.</div>
          ) : (
            <div className="tablewrap">
              <table className="rt rules labels">
                <thead>
                  <tr>
                    <th>Carrier (as tariffs give it)</th>
                    <th>Name in replies</th>
                    {editable ? <th aria-label="Remove" /> : null}
                  </tr>
                </thead>
                <tbody>
                  {draft.carrier_labels.map((e, i) => {
                    const setLabel = (patch: Partial<typeof e>) => set("carrier_labels", draft.carrier_labels.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                    return (
                      <tr key={i}>
                        <Cell label="Carrier (as tariffs give it)" error={errors[`carrier_labels.${i}.carrier`]}>
                          <input className="mono wide" value={e.carrier} onChange={(ev) => setLabel({ carrier: ev.target.value })} placeholder="KAROO AIR CARGO" aria-label={`Carrier ${i + 1}`} />
                        </Cell>
                        <Cell label="Name in replies" error={errors[`carrier_labels.${i}.label`]}>
                          <input className="wide" value={e.label} onChange={(ev) => setLabel({ label: ev.target.value })} placeholder="Karoo Air" aria-label={`Carrier ${i + 1} name in replies`} />
                        </Cell>
                        {editable ? (
                          <td className="rm">
                            <button type="button" className="btn ghost small" onClick={() => set("carrier_labels", draft.carrier_labels.filter((_, j) => j !== i))} aria-label={`Remove carrier name ${i + 1}`}>
                              ✕
                            </button>
                          </td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {editable && draft.carrier_labels.length < MAX_CARRIER_LABELS ? (
            <button type="button" className="btn ghost small addrow" onClick={() => set("carrier_labels", [...draft.carrier_labels, blankCarrierLabel()])}>
              + Add carrier name
            </button>
          ) : null}
        </section>

        <section className="sgroup">
          <h2>Margin rules</h2>
          <p className="hint">
            Turn buy rates into sell prices: markup on buy ({KIND_HINT.MARKUP_ON_BUY}), gross margin ({KIND_HINT.GROSS_MARGIN}) or a flat fee
            ({KIND_HINT.FLAT}). The most specific rule wins (mode, then origin, then destination); among equals the higher priority. A sell tariff
            needs no rule; a buy tariff without a matching rule is not quoted. Origin and destination: a country (NL), a UN/LOCODE (NLRTM), * for
            any place, or empty.
          </p>
          {errors.margin_rules ? <p className="ferr">{errors.margin_rules}</p> : null}
          {draft.margin_rules.length === 0 ? (
            <div className="emptyrules">No margin rules — only sell tariffs are quoted.</div>
          ) : (
            <div className="tablewrap">
              <table className="rt rules">
                <thead>
                  <tr>
                    <th>Rule id</th>
                    <th>Mode</th>
                    <th>Origin</th>
                    <th>Destination</th>
                    <th>Margin</th>
                    <th>Value</th>
                    <th>Minimum</th>
                    <th>Applies to</th>
                    <th>Priority</th>
                    {editable ? <th aria-label="Remove" /> : null}
                  </tr>
                </thead>
                <tbody>
                  {draft.margin_rules.map((r, i) => {
                    const at = `margin_rules.${i}`;
                    const flat = r.kind === "FLAT";
                    return (
                      <tr key={i}>
                        <Cell label="Rule id" error={errors[`${at}.id`]}>
                          <input className="mono" value={r.id} onChange={(e) => setRule(i, { id: e.target.value })} placeholder="air-default" aria-label={`Rule ${i + 1} id`} />
                        </Cell>
                        <Cell label="Mode" error={errors[`${at}.mode`]}>
                          <select value={r.mode} onChange={(e) => setRule(i, { mode: e.target.value })} aria-label={`Rule ${i + 1} mode`}>
                            <option value="">Any</option>
                            {MODES.map((m) => <option key={m} value={m}>{m}</option>)}
                          </select>
                        </Cell>
                        <Cell label="Origin" error={errors[`${at}.origin`]}>
                          <input className="mono short" value={r.origin} onChange={(e) => setRule(i, { origin: e.target.value })} placeholder="any" aria-label={`Rule ${i + 1} origin`} />
                        </Cell>
                        <Cell label="Destination" error={errors[`${at}.destination`]}>
                          <input className="mono short" value={r.destination} onChange={(e) => setRule(i, { destination: e.target.value })} placeholder="any" aria-label={`Rule ${i + 1} destination`} />
                        </Cell>
                        <Cell label="Margin" error={errors[`${at}.kind`]}>
                          <select className="kind" title={has(r.kind) ? KIND_HINT[r.kind] : undefined} value={r.kind} onChange={(e) => setRule(i, { kind: e.target.value, ...(e.target.value === "FLAT" ? { min_amount: "", min_currency: "" } : { currency: "" }) })} aria-label={`Rule ${i + 1} margin kind`}>
                            {KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                          </select>
                        </Cell>
                        <Cell label="Value" error={errors[`${at}.value`] ?? errors[`${at}.currency`]}>
                          <span className="withunit">
                            <input className="num" inputMode="decimal" value={r.value} onChange={(e) => setRule(i, { value: e.target.value })} placeholder={flat ? "25.00" : "12"} aria-label={`Rule ${i + 1} value`} />
                            {flat ? (
                              <select value={r.currency} onChange={(e) => setRule(i, { currency: e.target.value })} aria-label={`Rule ${i + 1} currency`}>
                                <option value="">—</option>
                                {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
                              </select>
                            ) : (
                              <span className="unit">%</span>
                            )}
                          </span>
                        </Cell>
                        <Cell label="Minimum" error={errors[`${at}.min_amount`] ?? errors[`${at}.min_currency`]}>
                          {flat ? (
                            <span className="muted">—</span>
                          ) : (
                            <span className="withunit">
                              <input className="num" inputMode="decimal" value={r.min_amount} onChange={(e) => setRule(i, { min_amount: e.target.value })} placeholder="none" aria-label={`Rule ${i + 1} minimum margin`} />
                              <select value={r.min_currency} onChange={(e) => setRule(i, { min_currency: e.target.value })} aria-label={`Rule ${i + 1} minimum currency`}>
                                <option value="">—</option>
                                {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
                              </select>
                            </span>
                          )}
                        </Cell>
                        <Cell label="Applies to" error={errors[`${at}.applies_to`]}>
                          <span className="ticks tight">
                            {CATEGORIES.map((c) => (
                              <label key={c} className="tick" title={CATEGORY_LABEL[c]}>
                                <input type="checkbox" checked={r.applies_to.includes(c)} onChange={(e) => setRule(i, { applies_to: toggle(r.applies_to, c, e.target.checked) })} />
                                <span>{CATEGORY_SHORT[c]}</span>
                              </label>
                            ))}
                          </span>
                        </Cell>
                        <Cell label="Priority" error={errors[`${at}.priority`]}>
                          <input className="num tiny" inputMode="numeric" value={r.priority} onChange={(e) => setRule(i, { priority: e.target.value })} aria-label={`Rule ${i + 1} priority`} />
                        </Cell>
                        {editable ? (
                          <td className="rm">
                            <button type="button" className="btn ghost small" onClick={() => set("margin_rules", draft.margin_rules.filter((_, j) => j !== i))} aria-label={`Remove rule ${i + 1}`}>
                              ✕
                            </button>
                          </td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {editable && draft.margin_rules.length < MAX_MARGIN_RULES ? (
            <button type="button" className="btn ghost small addrow" onClick={() => set("margin_rules", [...draft.margin_rules, blankMarginRule()])}>
              + Add margin rule
            </button>
          ) : null}
        </section>

        <section className="sgroup">
          <h2>FX and fuel index</h2>
          <p className="hint later">Stored now; live FX (P3a-2) and the fuel index (P3a-3) read them. Until then quotes use no FX snapshot and no fuel index.</p>
          <div className="fieldgrid">
            <Field label="FX source" error={errors.fx_source}>
              <select value={draft.fx_source} onChange={(e) => set("fx_source", e.target.value)}>
                <option value="ecb">ECB reference rates</option>
                <option value="manual">Our own rate table</option>
              </select>
            </Field>
          </div>
          <div className="fuelrows">
            <div className="flabel">Fuel index sources {errors.fuel_sources ? <span className="ferr">{errors.fuel_sources}</span> : null}</div>
            {draft.fuel_sources.length === 0 ? <div className="muted small">No fuel index series.</div> : null}
            {draft.fuel_sources.map((f, i) => {
              const at = `fuel_sources.${i}`;
              const setFuel = (patch: Partial<typeof f>) => set("fuel_sources", draft.fuel_sources.map((x, j) => (j === i ? { ...x, ...patch } : x)));
              return (
                <div className="fuelrow" key={i}>
                  <Field label="Series (as tariffs name it)" error={errors[`${at}.series`]}>
                    <input className="mono" value={f.series} onChange={(e) => setFuel({ series: e.target.value })} placeholder="WOB-DE-DIESEL" />
                  </Field>
                  <Field label="Source" error={errors[`${at}.source`]}>
                    <select value={f.source} onChange={(e) => setFuel({ source: e.target.value })}>
                      {FUEL_SOURCES.map((s) => <option key={s} value={s}>{FUEL_SOURCE_LABEL[s]}</option>)}
                    </select>
                  </Field>
                  <Field label="Prices" error={errors[`${at}.taxes`]}>
                    <select value={f.taxes} onChange={(e) => setFuel({ taxes: e.target.value })}>
                      <option value="with">With taxes</option>
                      <option value="without">Without taxes</option>
                    </select>
                  </Field>
                  {editable ? (
                    <button type="button" className="btn ghost small" onClick={() => set("fuel_sources", draft.fuel_sources.filter((_, j) => j !== i))} aria-label={`Remove fuel series ${i + 1}`}>
                      ✕
                    </button>
                  ) : null}
                </div>
              );
            })}
            {editable && draft.fuel_sources.length < MAX_FUEL_SERIES ? (
              <button type="button" className="btn ghost small addrow" onClick={() => set("fuel_sources", [...draft.fuel_sources, blankFuelSource()])}>
                + Add fuel index series
              </button>
            ) : null}
          </div>
        </section>

        <section className="sgroup">
          <h2>Model spend</h2>
          <p className="hint later">Stored now; the spend cap (P3a-5) enforces them. Today nothing stops a run on cost.</p>
          <div className="fieldgrid">
            <Field label="Per call (USD)" error={errors["llm_caps.per_call_usd"]}>
              <input inputMode="decimal" value={draft.llm_caps.per_call_usd} onChange={(e) => set("llm_caps", { ...draft.llm_caps, per_call_usd: e.target.value })} />
            </Field>
            <Field label="Per day (USD)" error={errors["llm_caps.daily_usd"]}>
              <input inputMode="decimal" value={draft.llm_caps.daily_usd} onChange={(e) => set("llm_caps", { ...draft.llm_caps, daily_usd: e.target.value })} />
            </Field>
            <Field label="Per month (USD)" error={errors["llm_caps.monthly_usd"]}>
              <input inputMode="decimal" value={draft.llm_caps.monthly_usd} onChange={(e) => set("llm_caps", { ...draft.llm_caps, monthly_usd: e.target.value })} />
            </Field>
            <Field group label="Model calls">
              <label className="tick">
                <input type="checkbox" checked={draft.llm_enabled} onChange={(e) => set("llm_enabled", e.target.checked)} />
                <span>Enabled</span>
              </label>
            </Field>
          </div>
        </section>

        <section className="sgroup">
          <h2>Retention</h2>
          <p className="hint later">Stored now; the purge command (P3b) applies this policy.</p>
          <div className="fieldgrid">
            <Field label="Raw mail and model I/O (days after close)" error={errors["retention.raw_mail_days"]}>
              <input inputMode="numeric" value={draft.retention.raw_mail_days} onChange={(e) => set("retention", { ...draft.retention, raw_mail_days: e.target.value })} />
            </Field>
            <Field label="Mail that is not a quote request (days)" error={errors["retention.non_quote_mail_days"]}>
              <input inputMode="numeric" value={draft.retention.non_quote_mail_days} onChange={(e) => set("retention", { ...draft.retention, non_quote_mail_days: e.target.value })} />
            </Field>
            <Field label="Pseudonymise contact data after (days)" error={errors["retention.pseudonymise_after_days"]}>
              <input inputMode="numeric" value={draft.retention.pseudonymise_after_days} onChange={(e) => set("retention", { ...draft.retention, pseudonymise_after_days: e.target.value })} />
            </Field>
            <Field label="Keep receipts (years)" error={errors["retention.receipts_years"]}>
              <input inputMode="numeric" value={draft.retention.receipts_years} onChange={(e) => set("retention", { ...draft.retention, receipts_years: e.target.value })} />
            </Field>
            <Field label="Archive of record (years held)" error={errors["retention.commercial_years"]}>
              <input inputMode="numeric" value={draft.retention.commercial_years} onChange={(e) => set("retention", { ...draft.retention, commercial_years: e.target.value })} />
            </Field>
            <Field group label="Policy">
              <div className="ticks column">
                <label className="tick">
                  <input type="checkbox" checked={draft.retention.archive_of_record} onChange={(e) => set("retention", { ...draft.retention, archive_of_record: e.target.checked })} />
                  <span>QuoteAgent is the archive of record</span>
                </label>
                <label className="tick">
                  <input type="checkbox" checked={draft.retention.auto_purge} onChange={(e) => set("retention", { ...draft.retention, auto_purge: e.target.checked })} />
                  <span>Purge automatically</span>
                </label>
              </div>
            </Field>
          </div>
        </section>
      </fieldset>

      {editable ? (
        <div className="savebar">
          <button type="submit" className="btn primary" disabled={pending}>
            {pending ? "Saving…" : `Save as version ${current + 1}`}
          </button>
          <span className="hint">Every save is a new version, kept in the history below with your name.</span>
        </div>
      ) : null}
      {message ? (
        <p className={`formmsg ${state.status === "saved" && !local ? "ok" : "bad"}`} role="status" aria-live="polite">
          {message}
        </p>
      ) : null}
    </form>
  );
}

/** One input with its label (or, for `group`, a set of ticks under a group label), then its error or hint. */
/** The chosen zone's own clock, after mount (the server's "now" would not match the browser's). */
function ZoneNow({ zone }: { zone: string }) {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);
  const valid = isTimeZone(zone);
  return (
    <div className="field">
      <span className="flabel">Local time there</span>
      <span id="time-zone-now" className="zone-now num" aria-live="off">
        {!valid ? "Pick a zone from the list" : now ? `${clockIn(zone, now)} in ${zone}` : " "}
      </span>
    </div>
  );
}

function Field({ label, hint, error, wide, group, children }: { label: string; hint?: string; error?: string; wide?: boolean; group?: boolean; children: ReactNode }) {
  const body = (
    <>
      <span className="flabel">{label}</span>
      {children}
    </>
  );
  return (
    <div className={`field${wide ? " wide" : ""}${error ? " invalid" : ""}`}>
      {group ? <div role="group" aria-label={label}>{body}</div> : <label>{body}</label>}
      {error ? <span className="ferr">{error}</span> : hint ? <span className="fhint">{hint}</span> : null}
    </div>
  );
}

function Cell({ label, error, children }: { label: string; error?: string; children: ReactNode }) {
  return (
    <td data-label={label} className={error ? "invalid" : undefined}>
      {children}
      {error ? <span className="ferr">{error}</span> : null}
    </td>
  );
}
