import Link from "next/link";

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
