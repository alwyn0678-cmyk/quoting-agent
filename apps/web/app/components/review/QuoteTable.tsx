"use client";

import { Icon } from "../Icon";
import { useReview } from "./ReviewProvider";
import type { OptionView, ReceiptLineView } from "./types";

/**
 * The quotation: every presented option with its transit, validity and all-in total (sell figures from the frozen
 * quote snapshot), Lowest/Fastest labels derived from those figures, each option's own notes from the email (and its
 * snapshot when the options come from different tariffs), and — for the option in focus — its charges as receipt
 * buttons (each opens that line's receipt). Without receipts (an older row) the charges are plain text.
 */
export function QuoteTable({ options, receipts }: { options: OptionView[]; receipts: Record<string, ReceiptLineView[]> | null }) {
  const { option, setOption, openReceipt, hasReceipts } = useReview();
  const sel = Math.min(option, options.length - 1);
  return (
    <div className="qtbl-wrap">
      <table className="qtbl">
        <caption className="sr-only">Options in this quotation</caption>
        <thead>
          <tr>
            <th scope="col" className="c-n">
              #
            </th>
            <th scope="col">Carrier</th>
            <th scope="col" className="c-t">
              Transit
            </th>
            <th scope="col" className="c-v">
              Valid until
            </th>
            <th scope="col" className="c-tot">
              All-in total
            </th>
          </tr>
        </thead>
        <tbody>
          {options.map((o, i) => {
            const lines = receipts?.[o.option_id] ?? null;
            const on = i === sel;
            return [
              <tr key={o.option_id} className={`qrow${on ? " sel" : ""}`} onClick={() => setOption(i)}>
                <td className="c-n num">{o.n}</td>
                <td className="c-c">
                  <button type="button" className="qpick" aria-pressed={on} onClick={(e) => (e.stopPropagation(), setOption(i))}>
                    {o.carrier}
                    <span className="sr-only">, option {o.n}{o.tags.length ? `, ${o.tags.join(" and ")}` : ""}</span>
                  </button>
                  {o.tags.map((t) => (
                    <span key={t} className="tg pl" aria-hidden>
                      {t}
                    </span>
                  ))}
                  <span className="q-sub">
                    Option {o.n} · {o.transit}
                  </span>
                </td>
                <td className="c-t num">{o.transit}</td>
                <td className="c-v">{o.validUntil}</td>
                <td className="c-tot">
                  <span className="tot money num">
                    <small>{o.currency}</small>
                    {o.amount}
                  </span>
                </td>
              </tr>,
              o.notes.length > 0 || o.snapshot ? (
                <tr key={`${o.option_id}-note`} className={`qnote${on ? " sel" : ""}`}>
                  <td colSpan={5}>
                    {o.snapshot ? (
                      <span>
                        Snapshot <span className="code">{o.snapshot}</span>
                      </span>
                    ) : null}
                    {o.notes.map((n) => (
                      <span key={n}>{n}</span>
                    ))}
                  </td>
                </tr>
              ) : null,
              on ? (
                <tr key={`${o.option_id}-chg`} className="chg">
                  <td colSpan={5}>
                    <div className="chg-in" role="group" aria-label={`Charges of option ${o.n}${hasReceipts && lines?.length ? " — open a charge's receipt" : ""}`}>
                      {hasReceipts && lines && lines.length > 0
                        ? lines.map((l, j) => (
                            <button key={`${l.code}-${j}`} type="button" className="cp" onClick={() => openReceipt(i, j)} title={`Receipt for ${l.description} (R)`}>
                              <Icon name="receipt" size={12} />
                              {l.description}
                            </button>
                          ))
                        : o.included.map((c) => (
                            <span key={c} className="cp static">
                              {c}
                            </span>
                          ))}
                    </div>
                  </td>
                </tr>
              ) : null,
            ];
          })}
        </tbody>
      </table>
    </div>
  );
}
