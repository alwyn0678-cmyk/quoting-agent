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
/** approve_request / activate_rate_import / reject_rate_import: the caller's role may not do this — a viewer
 *  (migration 0040: those acts need the reviewer or owner role). Matched by code, never by the database text. */
export const ROLE_REFUSED = "QA403";

export function describeMutationError(action: ReviewerAction, error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === CHANGED_SINCE_VIEWED) {
    return "This request changed since you viewed it — reload and review it again before approving.";
  }
  if (code === ROLE_REFUSED) {
    return `Your account has the viewer role: it can read requests but not ${VERB[action]} them — ask the owner for the reviewer role.`;
  }
  if (typeof code === "string" && STATE_CONFLICT_CODES.has(code)) {
    return "This request has already been handled or changed — the list now shows its current state.";
  }
  return `Couldn't ${VERB[action]} this request. Please try again; if it keeps failing, check the worker logs.`;
}

export type RateImportAction = "activate" | "reject";

/** activate_rate_import: the import's diff is stale — the active snapshots of its mapping are no longer
 *  the diff base it names, or one of its tariff ids was activated again through another mapping after it
 *  was created (migrations 0036, 0038, 0039; ASSUMPTIONS N4, N17). */
const STALE_DIFF = "QA409";
/** The fragment of 0039's mapping refusal (the other QA409 is the tariff-id one). */
const STALE_BASE_FRAGMENT = "diff base is stale";
/** rate_mappings.mapping_id's own check (migration 0036): only such an id is put into a message. */
const MAPPING_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/;
/** tariff_snapshots_one_active: two activations of the same tariff raced. */
const UNIQUE_VIOLATION = "23505";

/**
 * The refusals activate_rate_import / reject_rate_import raise (check_violation), matched by a fragment
 * of their own text in the migrations, first match wins — a test asserts every fragment still occurs
 * there and every such refusal, in any migration, is matched. The text itself is never shown: it names
 * ids and codes, and can leak schema details.
 */
export const RATE_RPC_REFUSALS: readonly [fragment: string, message: string][] = [
  ["has warnings the reviewer has not acknowledged", "Acknowledge every warning before activating — the database refused an activation with an unacknowledged warning."],
  ["is blocked by", "This import has blocking issues, so it cannot be activated — fix the sheet or the mapping and re-run the import."],
  ["a reviewer end date resolves INGEST_UFN only", "This import states its own validity, so it takes no end date — reload and activate it without one."],
  ["states no end date (INGEST_UFN)", "Enter the end date for its open-ended (until further notice) validity before activating."],
  ["is more than 400 days after", "That end date is more than 400 days after a tariff's start — pick an earlier one."],
  // 0038: the end date must make every snapshot load (it never extends a tariff past a line's own end)
  ["the line would outlast its tariff", "A line of this sheet ends after that end date, and a tariff cannot end before its lines — pick an end date on or after that line's own end, or fix the sheet and re-run the import."],
  ["the line would end before it starts", "A line without an end date starts after that end date, so it would end before it starts — pick a later end date."],
  ["would fill nothing", "This import is marked until further notice, but none of its tariffs is open-ended, so an end date would change nothing — re-run the import."],
  ["before it starts", "That end date is before a tariff's start — pick a later one."],
  // 0039: a tariff without loadTariff's hash (which quote receipts name) cannot become a snapshot
  ["carries no canonical_hash", "This import was made by an older version of the import tool and lacks the tariff fingerprints quotes are checked against — re-run the import, then activate the new one."],
  ["was already activated — a new snapshot needs a new version", "One of its tariff versions is already active, so it cannot be activated again — re-run the import with a new version."],
  ["carries no tariffs", "This import carries no tariffs, so there is nothing to activate."],
  ["not activatable", "This import was already activated, rejected or superseded — the page now shows its current state."],
  ["never rejected", "This import has been activated, so it can no longer be rejected — a newer import supersedes it."],
  ["a rejection needs a reason", "A rejection needs a reason (1–1000 characters)."],
  ["is not an import of the caller", "This import is not visible to your account — it may belong to another tenant."],
  ["only an authenticated reviewer can", "Sign in again — only a signed-in reviewer can activate or reject an import."],
  ["caller has no tenant", "Your account is not linked to a forwarder, so it cannot act on rate imports."],
];

/** What the page knew of the import when the action ran: its mapping, to name it in a stale refusal. */
export interface RateImportContext {
  mappingId?: string | null;
}

export function describeRateImportError(action: RateImportAction, error: unknown, context: RateImportContext = {}): string {
  const e = error as { code?: unknown; message?: unknown } | null;
  const code = e?.code;
  if (code === STALE_DIFF) {
    const text = typeof e?.message === "string" ? e.message : "";
    const known = typeof context.mappingId === "string" && MAPPING_ID_RE.test(context.mappingId) ? context.mappingId : null;
    const mapping = known ? `mapping ${known}` : "its mapping";
    const why = text.includes(STALE_BASE_FRAGMENT)
      ? `Another import of ${mapping} was activated after this one was made, so the active tariffs its diff was computed against have changed`
      : `One of its tariffs was activated again through another mapping after this import was made, so its diff against ${mapping} is out of date`;
    return `This import changed since you opened it — reload. ${why}: re-run the import before activating.`;
  }
  if (code === UNIQUE_VIOLATION) {
    return "Another activation of the same tariff happened at the same moment — reload to see which one is now active.";
  }
  if (code === ROLE_REFUSED) {
    return `Your account has the viewer role: it can read rate imports but not ${action} them — ask the owner for the reviewer role.`;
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
