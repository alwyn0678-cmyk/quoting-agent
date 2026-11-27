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

/** The list position as a query string: keyset cursor (after/before) plus the 1-based display page. */
function listQs(p: { after?: string | null; before?: string | null; page: number }): string {
  const qs = new URLSearchParams();
  if (p.after) qs.set("after", p.after);
  if (p.before) qs.set("before", p.before);
  if (p.page > 0) qs.set("page", String(p.page + 1));
  return qs.toString();
}

/** Newer/older page links by keyset cursor (review R2 #9); `page` is the 0-based display index. */
export function Pager({ hrefBase, page, older, newer }: { hrefBase: string; page: number; older: string | null; newer: string | null }) {
  if (!older && !newer) return null;
  const href = (qs: string) => (qs ? `${hrefBase}?${qs}` : hrefBase);
  return (
    <div className="pager">
      {newer ? <Link href={href(listQs({ before: newer, page: Math.max(0, page - 1) }))}>← Newer</Link> : <span />}
      {older ? <Link href={href(listQs({ after: older, page: page + 1 }))}>Older →</Link> : <span />}
    </div>
  );
}

export function RequestList({
  rows,
  selectedId,
  hrefBase,
  page,
  older,
  newer,
  at,
}: {
  rows: RowItem[];
  selectedId: string | null;
  hrefBase: string;
  page: number;
  older: string | null;
  newer: string | null;
  /** The cursor this page was read with, kept when a row is selected. */
  at: { after?: string; before?: string };
}) {
  if (rows.length === 0) {
    return (
      <div className="list">
        <div className="emptylist">Nothing here yet.</div>
        <Pager hrefBase={hrefBase} page={page} older={older} newer={newer} />
      </div>
    );
  }
  const position = listQs({ ...at, page });
  const pageQs = position ? `&${position}` : "";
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
      <Pager hrefBase={hrefBase} page={page} older={older} newer={newer} />
    </div>
  );
}
