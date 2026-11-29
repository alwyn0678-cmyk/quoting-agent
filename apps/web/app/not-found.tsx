import Link from "next/link";
import { Icon } from "./components/Icon";

/** Any route that does not exist. */
export default function NotFound() {
  return (
    <div className="state-page">
      <div className="state">
        <span className="state-ic" aria-hidden>
          <Icon name="search" size={20} />
        </span>
        <h1 className="state-title">Page not found</h1>
        <p>There is nothing at this address. It may have moved, or the link is incomplete.</p>
        <div className="state-acts">
          <Link href="/inbox" className="btn primary">
            Go to the inbox
          </Link>
          <Link href="/rates" className="btn">
            Rates
          </Link>
        </div>
      </div>
    </div>
  );
}
