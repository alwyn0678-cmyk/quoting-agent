const AREAS = ["req", "wait", "out", "why", "mode", "spend", "about"] as const;
const BARS = [38, 62, 45, 80, 52, 30, 68, 74, 41, 58, 86, 49, 63, 35];

/** While the overview's figures load: the page's own silhouette (tiles, the two charts, the cards) — no spinner, no
 *  layout jump when the figures arrive. One polite status for screen readers. */
export function OverviewSkeleton() {
  return (
    <div className="ov-sk" aria-busy="true">
      <span className="sr-only" role="status">
        Loading the overview…
      </span>
      <ul className="ov-kpis" aria-hidden>
        {Array.from({ length: 6 }, (_, i) => (
          <li key={i}>
            <div className="kt">
              <i className="ld-b w60" />
              <i className="ld-b w40" style={{ height: 24 }} />
              <i className="ld-b w80" />
            </div>
          </li>
        ))}
      </ul>
      <div className="ov-grid" aria-hidden>
        {AREAS.map((a) => (
          <div key={a} className={`ovc ${a}`}>
            <i className="ld-b w40" />
            <i className="ld-b w60" />
            {a === "req" || a === "spend" ? (
              <div className="sk-cols">
                {BARS.map((h, i) => (
                  <i key={i} style={{ height: `${h}%` }} />
                ))}
              </div>
            ) : (
              <>
                <i className="ld-b w90" />
                <i className="ld-b w80" />
                <i className="ld-b w70" />
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
