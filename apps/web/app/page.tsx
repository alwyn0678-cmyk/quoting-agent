import { ReviewScreen } from "./components/review/ReviewScreen";

export const dynamic = "force-dynamic";

type Params = { sel?: string | string[]; page?: string | string[]; after?: string | string[]; before?: string | string[]; f?: string | string[] };

export default function InboxPage({ searchParams }: { searchParams: Promise<Params> }) {
  return <ReviewScreen tab="inbox" searchParams={searchParams} />;
}
