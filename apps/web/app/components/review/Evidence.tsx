"use client";

import { useState } from "react";
import { NO_BRUSH, brushInput, brushedKey, pieces, type Brush, type BrushEvent } from "../../../src/lib/brush";
import type { FieldRow } from "../../../src/lib/fields";
import { Icon } from "../Icon";

/**
 * The email beside the fields the model read from it. The email is untrusted data: rendered as text (React text
 * nodes, white-space preserved) and never as HTML. A field is linked to the email only by the brushing rule
 * (src/lib/brush.ts: verbatim, standing alone, never fuzzy): each linked field gets a number, its words in the email
 * carry the same number, and hovering or focusing either highlights both.
 */
export function Evidence({
  body,
  rows,
  brushes,
  notStated,
  confidence,
  threshold,
}: {
  body: string;
  rows: FieldRow[];
  brushes: Brush[];
  notStated: string[];
  confidence: number | null;
  threshold: number;
}) {
  const [state, setState] = useState(NO_BRUSH);
  const on = (e: BrushEvent) => setState((s) => brushInput(s, e));
  const active = brushedKey(state);

  // Numbers follow the field list's order; only linked fields have one.
  const linked = new Map(brushes.map((b) => [b.key, b]));
  const numbered = rows.map((r) => r.brush).filter((k): k is string => !!k && linked.has(k));
  const num = new Map(numbered.map((k, i) => [k, i + 1]));

  // Cut the body at every mark; each marked piece knows its field (the first linked field covering it).
  const all = brushes.flatMap((b) => b.spans.map((s) => ({ ...s, key: b.key })));
  let at = 0;
  const parts = pieces(body, [], all).map((p) => {
    const start = at;
    at += p.text.length;
    const span = p.hl ? all.find((s) => s.start <= start && at <= s.end) : undefined;
    return { text: p.text, key: span?.key ?? null, last: span ? at === span.end : false };
  });

  return (
    <div className="evi">
      <section className="evi-mail" aria-labelledby="evi-mail-h">
        <div className="lab">
          <Icon name="mail" size={14} />
          <b id="evi-mail-h">Email</b>
          <span className="lab-t">{numbered.length > 0 ? "numbered words were read into fields" : "shown as received"}</span>
          <span className="tg pl">Untrusted</span>
        </div>
        <div className="doc" tabIndex={0} aria-label="The email as received (untrusted, shown as text)">
          {parts.map((p, i) =>
            p.key ? (
              <mark key={i} className={`mk${active === p.key ? " on" : ""}`} onMouseEnter={() => on({ type: "enter", key: p.key! })} onMouseLeave={() => on({ type: "leave", key: p.key! })}>
                {p.text}
                {p.last && num.has(p.key) ? <sup aria-label={`field ${num.get(p.key)}`}>{num.get(p.key)}</sup> : null}
              </mark>
            ) : (
              <span key={i}>{p.text}</span>
            ),
          )}
          {body.length === 0 ? <span className="muted">(no message body)</span> : null}
        </div>
      </section>
      <section className="evi-fields" aria-labelledby="evi-fields-h">
        <div className="lab">
          <b id="evi-fields-h">Fields</b>
          <span className="lab-t">as the model read them</span>
        </div>
        {rows.length === 0 ? (
          <p className="muted small">No extraction is stored for this request.</p>
        ) : (
          <ol className="fl">
            {rows.map((r, i) => {
              const n = r.brush ? num.get(r.brush) : undefined;
              const isOn = !!r.brush && active === r.brush;
              const content = (
                <>
                  <span className={`fl-n${n ? "" : " none"}`} aria-hidden>
                    {n ?? ""}
                  </span>
                  <span className="fl-k">{r.label}</span>
                  <span className={`fl-v${r.warn ? " warn" : ""}`}>
                    {r.value}
                    {r.code ? <span className="code">{r.code}</span> : null}
                    {r.fieldConfidence ? (
                      <span className={`fl-c num${r.fieldConfidence.low ? " low" : ""}`} title={`The model's confidence in this field: ${r.fieldConfidence.value.toFixed(2)}`}>
                        {r.fieldConfidence.value.toFixed(2)}
                      </span>
                    ) : null}
                  </span>
                </>
              );
              return (
                <li key={`${r.label}-${i}`} className={`fl-row${isOn ? " on" : ""}`}>
                  {n && r.brush ? (
                    <button
                      type="button"
                      className="fl-link"
                      aria-describedby="evi-mail-h"
                      aria-label={`${r.label}: ${r.value} — field ${n}, read from the email's words “${linked.get(r.brush)!.value}”`}
                      onMouseEnter={() => on({ type: "enter", key: r.brush! })}
                      onMouseLeave={() => on({ type: "leave", key: r.brush! })}
                      onFocus={() => on({ type: "focus", key: r.brush! })}
                      onBlur={() => on({ type: "blur", key: r.brush! })}
                    >
                      {content}
                    </button>
                  ) : (
                    <div className="fl-link static">{content}</div>
                  )}
                  {isOn && r.brush ? <span className="fl-q">read from “{linked.get(r.brush)!.value}”</span> : null}
                </li>
              );
            })}
            {notStated.length > 0 ? (
              <li className="fl-row miss">
                <div className="fl-link static">
                  <span className="fl-n none" aria-hidden>
                    –
                  </span>
                  <span className="fl-k">Not stated</span>
                  <span className="fl-v">{notStated.join(", ")}</span>
                </div>
              </li>
            ) : null}
          </ol>
        )}
        {confidence !== null ? (
          <div className="conf">
            <span>
              Confidence <b className="num">{confidence.toFixed(2)}</b> · threshold <span className="num">{threshold.toFixed(2)}</span>
            </span>
            <span className="bar" role="img" aria-label={`Confidence ${confidence.toFixed(2)} against a threshold of ${threshold.toFixed(2)}`}>
              <i className={confidence < threshold ? "low" : ""} style={{ width: `${Math.round(Math.min(1, Math.max(0, confidence)) * 100)}%` }} />
              <em style={{ left: `${Math.round(threshold * 100)}%` }} />
            </span>
          </div>
        ) : null}
      </section>
    </div>
  );
}
