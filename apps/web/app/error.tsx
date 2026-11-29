"use client";

import Link from "next/link";
import { Icon } from "./components/Icon";

/** Route error boundary: an unexpected error renders this panel instead of a blank crash. */
export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="state-page">
      <div className="state err" role="alert">
        <span className="state-ic" aria-hidden>
          <Icon name="alert" size={20} />
        </span>
        <h1 className="state-title">Something went wrong</h1>
        <p>This view could not be shown. Your data is unaffected — reload it, or go back to the inbox.</p>
        {error.digest ? <p className="ref">Reference {error.digest}</p> : null}
        <div className="state-acts">
          <button type="button" className="btn primary" onClick={reset}>
            <Icon name="refresh" size={14} />
            Try again
          </button>
          <Link href="/inbox" className="btn">
            Go to the inbox
          </Link>
        </div>
      </div>
    </div>
  );
}
