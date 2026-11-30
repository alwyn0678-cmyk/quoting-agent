"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { fxRateText, snapshotFor, sourceTrail, type Provenance } from "../../../src/lib/provenance";
import { dayMonthYear, stamp } from "../../../src/lib/fields";
import { inertOutside, modalOpen } from "../../../src/lib/modal";
import { Icon } from "../Icon";
import { useReview } from "./ReviewProvider";
import type { OptionView } from "./types";

const NARROW = "(max-width: 1279px)";

/**
 * One quote line's receipt (R or a charge's button opens it; Esc or × closes it; focus moves in and returns): the
 * rate line, its source, the tariff snapshot and validity, the FX rate and its source and date, the guard's result
 * and who activated the tariff — provenance from request_provenance (migration 0041). No buy amount, margin or cost
 * ever reaches the browser; the only figure here is the option's all-in total the customer sees.
 * Wide screens: a card at the top of the inspector. Narrower: a sheet over the page (modal, focus kept inside).
 */
export function ReceiptDrawer({ provenance, options, guardPassed }: { provenance: Provenance | null; options: OptionView[]; guardPassed: boolean }) {
  const { receipt, closeReceipt, openReceipt } = useReview();
  const box = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  // The sheet (narrow screens) is modal; the inspector card (wide) is not.
  const [modal, setModal] = useState(false);
  useEffect(() => {
    if (!receipt.open) return;
    const mq = window.matchMedia(NARROW);
    const sync = () => setModal(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, [receipt.open]);

  useEffect(() => {
    if (receipt.open) heading.current?.focus();
  }, [receipt.open, receipt.option, receipt.line]);

  // Narrow screens: a modal sheet — everything outside it is inert (modal.ts), Esc closes it here (the page's keys stand
  // down while a modal is open), and Tab stays inside it.
  const undoInert = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!receipt.open || !modal || !wrap.current) return;
    undoInert.current = inertOutside(wrap.current, document.body);
    return () => {
      undoInert.current?.();
      undoInert.current = null;
    };
  }, [receipt.open, modal]);
  // closing lifts the inert first, so focus can return to what opened the sheet
  const close = useCallback(() => {
    undoInert.current?.();
    undoInert.current = null;
    closeReceipt();
  }, [closeReceipt]);
  useEffect(() => {
    if (!receipt.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (modalOpen(null, box.current)) return; // another modal (the ⌘K palette) owns the keyboard
      if (e.key === "Escape" && box.current?.getAttribute("aria-modal") === "true" && !e.defaultPrevented) {
        e.preventDefault();
        close();
        return;
      }
      if (e.key !== "Tab" || !box.current || !window.matchMedia(NARROW).matches) return;
      const f = [...box.current.querySelectorAll<HTMLElement>("button, [href], [tabindex]:not([tabindex='-1'])")];
      if (f.length === 0) return;
      const [first, last] = [f[0]!, f[f.length - 1]!];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === heading.current)) (e.preventDefault(), last.focus());
      else if (!e.shiftKey && document.activeElement === last) (e.preventDefault(), first.focus());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [receipt.open, close]);

  if (!receipt.open) return null;
  const option = options[receipt.option];
  const prov = provenance?.options.find((o) => o.option_id === option?.option_id) ?? null;
  const line = prov?.lines[receipt.line] ?? null;
  const snap = provenance && line ? snapshotFor(provenance, line) : null;
  const trail = sourceTrail(line?.source_ref ?? null);

  return (
    <div className="rc-modal" ref={wrap}>
      <div className="rc-scrim" onClick={close} aria-hidden />
      <section ref={box} className="rc card" role="dialog" aria-modal={modal} aria-labelledby="rc-h">
        <header className="rc-hd">
          <Icon name="receipt" size={15} />
          <h2 id="rc-h" ref={heading} tabIndex={-1}>
            One quote line’s receipt
          </h2>
          <kbd aria-hidden>Esc</kbd>
          <button type="button" className="icon-btn" onClick={close} aria-label="Close receipt (Esc)">
            <Icon name="x" size={14} />
          </button>
        </header>

        {!option || !prov || !line ? (
          <p className="rc-none">{provenance ? "This option has no rate-backed lines to show." : "The receipt could not be read for this request. Nothing is shown rather than a guess."}</p>
        ) : (
          <>
            {prov.lines.length > 1 ? (
              <div className="rc-lines" role="group" aria-label={`Lines of option ${option.n}`}>
                {prov.lines.map((l, j) => (
                  <button key={`${l.code}-${j}`} type="button" className={`cp${j === receipt.line ? " on" : ""}`} aria-pressed={j === receipt.line} onClick={() => openReceipt(receipt.option, j)}>
                    {l.description}
                  </button>
                ))}
              </div>
            ) : null}
            <ol className="chain">
              <li>
                <div className="k">Quote line</div>
                <div className="v">
                  Option {option.n} · {line.description}
                  {line.equipment ? <> · <span className="code">{line.equipment}</span></> : null}
                </div>
              </li>
              <li>
                <div className="k">Rate line</div>
                <div className="v">
                  {prov.carrier} · {line.origin} → {line.destination}
                  {line.equipment ? <> · <span className="code">{line.equipment}</span></> : null} · <span className="code">{line.code}</span>
                </div>
              </li>
              <li>
                <div className="k">Source</div>
                <div className="v mono-v">
                  {trail.length > 0 ? (
                    trail.join(" › ")
                  ) : line.source_withheld ? (
                    <span className="mu">Withheld — not in a recognised format, or it names an amount</span>
                  ) : (
                    <span className="mu">No source reference in the tariff</span>
                  )}
                </div>
              </li>
              <li>
                <div className="k">Snapshot</div>
                <div className="v">
                  <span className="code">{line.tariff_version}</span>
                  {snap ? <> · valid {dayMonthYear(snap.valid_from)} – {dayMonthYear(snap.valid_to)}</> : null}
                  <span className="sub">
                    {line.tariff_id}
                    {snap?.id ? (
                      <>
                        {" "}· snapshot <span className="code">{snap.id.slice(0, 8)}</span>
                      </>
                    ) : null}
                  </span>
                </div>
              </li>
              {prov.fx.length > 0 ? (
                prov.fx.map((f) => (
                  <li key={`${f.from}-${f.to}`}>
                    <div className="k">
                      FX · {f.source}, {dayMonthYear(f.as_of)}
                    </div>
                    <div className="v num">{fxRateText(f)}</div>
                  </li>
                ))
              ) : (
                <li>
                  <div className="k">FX</div>
                  <div className="v mu">No conversion in this option</div>
                </li>
              )}
              <li>
                <div className="k">Guard</div>
                {guardPassed ? <div className="v ok">Re-derived independently · matches</div> : <div className="v mu">No guard result recorded</div>}
              </li>
              <li>
                <div className="k">Activated by</div>
                {snap ? (
                  <div className="v">
                    {snap.activated_by_email ?? "A reviewer"} · {stamp(snap.activated_at)}
                    {snap.file_name ? <span className="sub">from {snap.file_name}</span> : null}
                  </div>
                ) : (
                  <div className="v mu">Not recorded — this tariff was not loaded through a rate import</div>
                )}
              </li>
            </ol>
            <footer className="rc-tt">
              <div>
                <small>In the total of option {option.n}</small>
                <b className="money total num">{option.total}</b>
              </div>
              <span className="lk">
                <Icon name="lock" size={12} />
                Buy and margin stay server-side
              </span>
            </footer>
          </>
        )}
      </section>
    </div>
  );
}
