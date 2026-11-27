import Link from "next/link";
import { StatusBadge } from "./StatusBadge";

export interface RowItem {
  id: string;
  title: string;
  subtitle: string;
  status: string;
  amount?: string;
  flag?: boolean;
  archived?: boolean;
}

/** First alphanumeric of the sender name/address — a compact avatar glyph. */
function initial(s: string): string {
  const name = s.replace(/<[^>]*>/, "").trim() || s;
  const m = name.match(/[A-Za-z0-9]/);
  return (m ? m[0] : "?").toUpperCase();
}

/** Newer/older page links; `page` is the 0-based index, the URL's ?page= is 1-based (omitted for page 1). */
function Pager({ hrefBase, page, hasMore }: { hrefBase: string; page: number; hasMore: boolean }) {
  if (page === 0 && !hasMore) return null;
  return (
    <div className="pager">
      {page > 0 ? <Link href={page === 1 ? hrefBase : `${hrefBase}?page=${page}`}>← Newer</Link> : <span />}
      {hasMore ? <Link href={`${hrefBase}?page=${page + 2}`}>Older →</Link> : <span />}
    </div>
  );
}

export function RequestList({
  rows,
  selectedId,
  hrefBase,
  page,
  hasMore,
}: {
  rows: RowItem[];
  selectedId: string | null;
  hrefBase: string;
  page: number;
  hasMore: boolean;
}) {
  if (rows.length === 0) {
    return (
      <div className="list">
        <div className="emptylist">Nothing here yet.</div>
        <Pager hrefBase={hrefBase} page={page} hasMore={hasMore} />
      </div>
    );
  }
  const pageQs = page > 0 ? `&page=${page + 1}` : "";
  return (
    <div className="list">
      {rows.map((r) => (
        <Link
          key={r.id}
          href={`${hrefBase}?sel=${r.id}${pageQs}`}
          className={`row ${r.id === selectedId ? "sel" : ""}`}
        >
          <div className="top-ln">
            <span className="ava" aria-hidden>
              {initial(r.title)}
            </span>
            <span className="nm">{r.title}</span>
          </div>
          <div className="sub">{r.subtitle}</div>
          <div className="meta">
            {r.amount ? <span className="amt">{r.amount}</span> : <span />}
            <span className="badges">
              {r.flag ? (
                <span className="flagmark" title="injection flagged">
                  ⚠
                </span>
              ) : null}
              {r.archived ? <span className="chip arch">Archived</span> : null}
              <StatusBadge status={r.status} />
            </span>
          </div>
        </Link>
      ))}
      <Pager hrefBase={hrefBase} page={page} hasMore={hasMore} />
    </div>
  );
}
