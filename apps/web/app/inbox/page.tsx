import { ReviewScreen } from "../components/review/ReviewScreen";

export const dynamic = "force-dynamic";

type Params = { sel?: string | string[]; page?: string | string[]; after?: string | string[]; before?: string | string[]; f?: string | string[] };

/** The inbox (Stage 3 moved it from "/": the Overview is the landing page; an old "/?sel=…" link is forwarded here). */
export default function InboxPage({ searchParams }: { searchParams: Promise<Params> }) {
  return <ReviewScreen tab="inbox" searchParams={searchParams} />;
}
