/**
 * Plain-language messages for reviewer actions that fail. The reviewer RPCs raise check_violation
 * (23514) when the request is no longer in a state the action applies to — usually because another
 * reviewer acted first — so that case reads as information, not an error. Anything else gets a short
 * "what failed, what to do" line. Raw database text is never shown (it can leak schema details).
 */

export type ReviewerAction = "approve" | "archive" | "unarchive" | "requeue";

const VERB: Record<ReviewerAction, string> = {
  approve: "approve",
  archive: "archive",
  unarchive: "restore",
  requeue: "re-run",
};

const STATE_CONFLICT_CODES = new Set(["23514", "P0001"]);
/** approve_request: the request changed since the reviewer's view was rendered (migration 0031). */
const CHANGED_SINCE_VIEWED = "QA409";

export function describeMutationError(action: ReviewerAction, error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === CHANGED_SINCE_VIEWED) {
    return "This request changed since you viewed it — reload and review it again before approving.";
  }
  if (typeof code === "string" && STATE_CONFLICT_CODES.has(code)) {
    return "This request has already been handled or changed — the list now shows its current state.";
  }
  return `Couldn't ${VERB[action]} this request. Please try again; if it keeps failing, check the worker logs.`;
}

export type RateImportAction = "activate" | "reject";

/** activate_rate_import: a newer snapshot of one of the import's tariffs was activated after the import
 *  was created, so its diff (and rate-jump warnings) are stale (migration 0036, ASSUMPTIONS N4). */
const STALE_DIFF = "QA409";
/** tariff_snapshots_one_active: two activations of the same tariff raced. */
const UNIQUE_VIOLATION = "23505";

/**
 * The refusals activate_rate_import / reject_rate_import raise (check_violation), matched by a fragment
 * of their own text in migration 0036 — a test asserts every fragment still occurs there. The text
 * itself is never shown: it names ids and codes, and can leak schema details.
 */
export const RATE_RPC_REFUSALS: readonly [fragment: string, message: string][] = [
  ["has warnings the reviewer has not acknowledged", "Acknowledge every warning before activating — the database refused an activation with an unacknowledged warning."],
  ["is blocked by", "This import has blocking issues, so it cannot be activated — fix the sheet or the mapping and re-run the import."],
  ["a reviewer end date resolves INGEST_UFN only", "This import states its own validity, so it takes no end date — reload and activate it without one."],
  ["states no end date (INGEST_UFN)", "Enter the end date for its open-ended (until further notice) validity before activating."],
  ["is more than 400 days after", "That end date is more than 400 days after a tariff's start — pick an earlier one."],
  ["before it starts", "That end date is before a tariff's start — pick a later one."],
  ["was already activated — a new snapshot needs a new version", "One of its tariff versions is already active, so it cannot be activated again — re-run the import with a new version."],
  ["carries no tariffs", "This import carries no tariffs, so there is nothing to activate."],
  ["not activatable", "This import was already activated, rejected or superseded — the page now shows its current state."],
  ["never rejected", "This import has been activated, so it can no longer be rejected — a newer import supersedes it."],
  ["a rejection needs a reason", "A rejection needs a reason (1–1000 characters)."],
  ["is not an import of the caller", "This import is not visible to your account — it may belong to another tenant."],
  ["only an authenticated reviewer can", "Sign in again — only a signed-in reviewer can activate or reject an import."],
  ["caller has no tenant", "Your account is not linked to a forwarder, so it cannot act on rate imports."],
];

export function describeRateImportError(action: RateImportAction, error: unknown): string {
  const e = error as { code?: unknown; message?: unknown } | null;
  const code = e?.code;
  if (code === STALE_DIFF) {
    return "This import changed since you opened it — reload. A newer version of one of its tariffs was activated, so its diff is out of date: re-run the import before activating.";
  }
  if (code === UNIQUE_VIOLATION) {
    return "Another activation of the same tariff happened at the same moment — reload to see which one is now active.";
  }
  if (typeof code === "string" && STATE_CONFLICT_CODES.has(code)) {
    const text = typeof e?.message === "string" ? e.message : "";
    const hit = RATE_RPC_REFUSALS.find(([fragment]) => text.includes(fragment));
    return hit ? hit[1] : "This import has already been handled or changed — the page now shows its current state.";
  }
  return `Couldn't ${action} this import. Please try again; if it keeps failing, check the server logs.`;
}

/** Cookie carrying one flash message to the next render. Short-lived and httpOnly. */
export const FLASH_COOKIE = "qa_flash";
