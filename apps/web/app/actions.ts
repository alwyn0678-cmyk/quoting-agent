"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import {
  describeMutationError, describeRateImportError, FLASH_COOKIE, type RateImportAction, type RateImportContext, type ReviewerAction,
} from "../src/lib/flash";
import { createSupabaseServerClient } from "../lib/supabase/server";
import { approveRequest, archiveRequest, unarchiveRequest, requeueRequest, type RpcCaller } from "../src/lib/approve";
import { activateRateImport, activationState, getRateImport, rejectRateImport, rejectionReason } from "../src/lib/rates";
import { describeSettingsError, docFromDraft, draftFromJson, updateCompanySettings, type SettingsFormState } from "../src/lib/settings";

/** Re-render every view a mutation can affect. */
function revalidateAll(): void {
  revalidatePath("/");
  revalidatePath("/inbox");
  revalidatePath("/quotes");
  revalidatePath("/archive");
}

/**
 * Run one reviewer mutation without letting an RPC error crash the page. The SECURITY DEFINER RPCs
 * RAISE on a state conflict (double-approve, double-archive, …) — expected under racing reviewers.
 * The error is logged AND shown to the reviewer once (flash cookie), and the views revalidate so the
 * true DB state renders — a failed approve is never silent.
 */
async function runMutation(
  action: ReviewerAction,
  requestId: string,
  mutate: (client: RpcCaller, requestId: string) => Promise<void>,
): Promise<void> {
  if (!requestId) {
    console.error(`${action}: missing requestId in form data — ignoring the submission`);
    return;
  }
  try {
    const supabase = await createSupabaseServerClient();
    await mutate(supabase, requestId);
    // A later success must never sit under an earlier failure's message.
    (await cookies()).delete(FLASH_COOKIE);
  } catch (error) {
    console.error(`${action}: RPC failed for request ${requestId}`, error);
    (await cookies()).set(FLASH_COOKIE, describeMutationError(action, error), {
      maxAge: 15,
      httpOnly: true,
      sameSite: "lax",
      path: "/",
    });
  }
  revalidateAll();
}

/** Consume the one-time reviewer message once it has been displayed (called by FlashNote). */
export async function clearFlashAction(): Promise<void> {
  (await cookies()).delete(FLASH_COOKIE);
}

/**
 * Approve → CLAIM for send (D-27 outbox). The dashboard holds no secrets and never sends: it only
 * calls the gated approve_request RPC, which atomically moves the request awaiting_review → 'sending'
 * (exactly-once, tenant-scoped — P-APPROVE-AUTH) only if nothing changed since the reviewer's view
 * (approval fingerprint, migration 0031). The trusted send-outbox worker (service_role + Graph)
 * then sends the reply and finalizes to 'sent' (recording the real, non-forgeable drafts.sent_at).
 */
export async function approveAction(formData: FormData): Promise<void> {
  // the fingerprint of the exact view the reviewer approved (rendered with it; review R2 #5)
  const fingerprint = String(formData.get("fingerprint") ?? "");
  await runMutation("approve", String(formData.get("requestId") ?? ""), (client, id) => approveRequest(client, id, fingerprint));
}

/** Soft-archive a terminal request (sent / escalated / error). */
export async function archiveAction(formData: FormData): Promise<void> {
  await runMutation("archive", String(formData.get("requestId") ?? ""), archiveRequest);
}

/** Restore an archived request to its active lists. */
export async function unarchiveAction(formData: FormData): Promise<void> {
  await runMutation("unarchive", String(formData.get("requestId") ?? ""), unarchiveRequest);
}

/** Re-run an escalated/errored request: reset it to 'received' so the autonomous agent re-processes it. */
export async function requeueAction(formData: FormData): Promise<void> {
  await runMutation("requeue", String(formData.get("requestId") ?? ""), requeueRequest);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One reviewer act on a rate import (P2a C3). `mutate` returns a message when the input is refused
 * before any RPC (shown as the flash), or throws the RPC's error (described in plain English, never
 * the database text — with what `mutate` noted of the import in `context`, e.g. its mapping). Success
 * clears any earlier message. The Rates views always revalidate, so the import's true state renders.
 */
async function runRateMutation(
  action: RateImportAction,
  importId: string,
  mutate: (client: Awaited<ReturnType<typeof createSupabaseServerClient>>, context: RateImportContext) => Promise<string | null>,
): Promise<void> {
  if (!UUID_RE.test(importId)) {
    console.error(`${action}_rate_import: missing or malformed importId in form data — ignoring the submission`);
    return;
  }
  let message: string | null;
  const context: RateImportContext = {};
  try {
    message = await mutate(await createSupabaseServerClient(), context);
  } catch (error) {
    console.error(`${action}_rate_import: RPC failed for import ${importId}`, error);
    message = describeRateImportError(action, error, context);
  }
  const jar = await cookies();
  if (message) jar.set(FLASH_COOKIE, message, { maxAge: 15, httpOnly: true, sameSite: "lax", path: "/" });
  else jar.delete(FLASH_COOKIE);
  revalidatePath("/rates");
  revalidatePath(`/rates/${importId}`);
  revalidatePath("/rates/snapshots");
}

/**
 * Activate a rate import (the reviewer's act). The form posts the import id, the warning codes the
 * reviewer ticked and — for an open-ended (UFN) validity — their end date. Everything posted is
 * untrusted: the import is re-read through the session (RLS) and the same activation rule the button
 * uses is re-run on it, so a refused input never reaches the RPC; activate_rate_import then enforces
 * every rule again in the database (blocked, unacknowledged, end-date span, stale diff, tenant).
 */
export async function activateImportAction(formData: FormData): Promise<void> {
  const importId = String(formData.get("importId") ?? "");
  await runRateMutation("activate", importId, async (client, context) => {
    const view = await getRateImport(client, importId);
    if (!view) return "This import is not visible to your account — it may belong to another tenant.";
    context.mappingId = view.mapping_id; // a stale refusal names it (QA409)
    const acknowledged = formData.getAll("ack").map(String);
    const validTo = String(formData.get("valid_to") ?? "").trim() || null;
    const state = activationState(view.facts, acknowledged, validTo);
    if (!state.request) return state.reasons[0] ?? "This import cannot be activated as it stands.";
    await activateRateImport(client, state.request);
    return null;
  });
}

/** Reject an import that was never activated, with the reviewer's reason (reject_rate_import). */
export async function rejectImportAction(formData: FormData): Promise<void> {
  const importId = String(formData.get("importId") ?? "");
  await runRateMutation("reject", importId, async (client) => {
    const reason = rejectionReason(String(formData.get("reason") ?? ""));
    if (!reason.ok) return reason.message;
    await rejectRateImport(client, importId, reason.reason);
    return null;
  });
}

/**
 * Save the company settings (the owner's act, P3a-1). The posted draft is untrusted: it is parsed by shape
 * (draftFromJson) and judged field by field (docFromDraft, the same rule the form ran), so an invalid draft
 * never reaches the RPC; update_company_settings then checks the role (QA403 for anyone but the owner), the
 * version the owner edited (QA409 when another save landed first) and the shape again, writes the new version,
 * its history row and an audit row. The result returns to the form (useActionState) — never the database text.
 */
export async function saveSettingsAction(_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> {
  const draft = draftFromJson(String(formData.get("draft") ?? ""));
  const expected = Number(formData.get("expected_version"));
  if (!draft || !Number.isInteger(expected) || expected < 1) {
    return { status: "refused", message: "The form could not be read — reload the page and make your change again." };
  }
  const checked = docFromDraft(draft);
  if (!checked.ok) return { status: "invalid", message: "Fix the fields marked in red — nothing was saved.", errors: checked.errors };
  try {
    const saved = await updateCompanySettings(await createSupabaseServerClient(), checked.doc, expected);
    revalidatePath("/settings");
    return saved.changed.length === 0
      ? { status: "saved", message: "Nothing changed — the settings are as they were.", version: saved.version }
      : { status: "saved", message: `Saved as version ${saved.version}. The next quote run uses these settings.`, version: saved.version };
  } catch (error) {
    console.error("update_company_settings: RPC failed", error);
    return { status: "refused", message: describeSettingsError(error) };
  }
}
