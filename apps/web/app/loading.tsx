/** While a page's data loads: the shell's silhouette and a quiet skeleton — no spinner, no layout jump. */
export default function Loading() {
  return (
    <div className="ld" aria-busy="true">
      <span className="sr-only" role="status">
        Loading…
      </span>
      <div className="ld-side" aria-hidden>
        <i className="ld-b w60" />
        <i className="ld-b w90 tall" />
        <i className="ld-b w70" />
        <i className="ld-b w80" />
        <i className="ld-b w60" />
        <i className="ld-b w70" />
      </div>
      <div className="ld-main" aria-hidden>
        <i className="ld-b title" />
        <i className="ld-b w40" />
        <div className="ld-card">
          <i className="ld-b w90" />
          <i className="ld-b w80" />
          <i className="ld-b w70" />
          <i className="ld-b w85" />
        </div>
      </div>
    </div>
  );
}
