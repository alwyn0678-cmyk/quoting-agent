import { axisLabelSets } from "../../../src/lib/overview";
import { PointNav } from "./PointNav";

export interface ChartPart {
  /** The mark class (.mk-q …): its fill in the column, its line key in the tooltip. */
  mark: string;
  name: string;
  value: number;
  text: string;
}
export interface ChartColumn {
  key: string;
  /** The x label ("24 Nov"). */
  label: string;
  /** The tooltip's title ("Tue 24 Nov 2026"). */
  long: string;
  /** Bottom to top. */
  parts: ChartPart[];
  total: number;
  totalText: string;
  /** The point's accessible name: every value of the day in one sentence. */
  aria: string;
}

const align = (i: number, n: number) => (i < n / 3 ? "start" : i >= (2 * n) / 3 ? "end" : "center");

/**
 * A column chart in plain HTML (server-rendered, no measuring, no library): columns on one baseline, capped at 24 px,
 * stacked segments with a 2 px surface gap and a 4 px data-end, solid hairline gridlines at round ticks, sparse x
 * labels (a subset when the card is narrow), the plot filling its card's height, an optional reference rule (the stored daily cap). Each day is one point of
 * a keyboard group (PointNav) with the same tooltip on hover and focus; the caller renders the table twin.
 */
export function ColumnChart({ columns, top, ticks, tickText, height, label, cap }: {
  columns: ChartColumn[];
  top: number;
  ticks: number[];
  tickText: (n: number) => string;
  height: number;
  label: string;
  cap?: { at: number; text: string } | null;
}) {
  const n = columns.length;
  const { wide, narrow: narrowList } = axisLabelSets(n);
  const narrow = new Set(narrowList);
  return (
    <div className="cc" style={{ ["--n" as string]: n }}>
      <div className="cc-plot" style={{ minHeight: height }}>
        <div className="cc-y" aria-hidden>
          {ticks.map((t) => (
            <span key={t} className={`cc-t${t === 0 ? " base" : ""}`} style={{ top: `${(1 - t / top) * 100}%` }}>
              <i>{tickText(t)}</i>
            </span>
          ))}
        </div>
        {cap ? (
          <div className="cc-cap mk-cap" style={{ top: `${(1 - cap.at) * 100}%` }} aria-hidden>
            <span>{cap.text}</span>
          </div>
        ) : null}
        <PointNav className="cc-cols" label={label}>
          {columns.map((c, i) => (
            <div key={c.key} className="cc-col" data-point="" data-align={align(i, n)} role="listitem" tabIndex={i === n - 1 ? 0 : -1} aria-label={c.aria}>
              <div className="cc-bar" style={{ height: `${top > 0 ? (c.total / top) * 100 : 0}%` }}>
                {/* each segment grows by its SHARE of the column (the shares sum to 1, so they fill the bar whatever the
                    scale — a flex-grow sum below 1 would leave the bar part-empty) */}
                {c.parts
                  .filter((p) => p.value > 0 && c.total > 0)
                  .map((p) => (
                    <i key={p.name} className={`cc-seg ${p.mark}`} style={{ flexGrow: p.value / c.total }} />
                  ))}
              </div>
              <div className="cc-tip" aria-hidden>
                <b>{c.long}</b>
                {c.parts.length > 1 ? (
                  <>
                    {[...c.parts].reverse().map((p) => (
                      <div key={p.name} className="tip-r">
                        <i className={`key ${p.mark}`} />
                        <strong>{p.text}</strong>
                        <span>{p.name}</span>
                      </div>
                    ))}
                    <div className="tip-r tot">
                      <i />
                      <strong>{c.totalText}</strong>
                      <span>in all</span>
                    </div>
                  </>
                ) : (
                  <div className="tip-r">
                    <i className={`key ${c.parts[0]?.mark ?? ""}`} />
                    <strong>{c.totalText}</strong>
                    <span>{c.parts[0]?.name}</span>
                  </div>
                )}
              </div>
            </div>
          ))}
        </PointNav>
      </div>
      <div className="cc-x" aria-hidden>
        {wide.map((i) => (
          <span key={i} className={[i === 0 ? "first" : "", i === n - 1 ? "last" : "", narrow.has(i) ? "" : "wide"].filter(Boolean).join(" ") || undefined} style={{ gridColumn: i + 1 }}>
            {columns[i]!.label}
          </span>
        ))}
      </div>
    </div>
  );
}
