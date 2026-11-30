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
import { callInviteMember, describeTeamRefusal, readInviteForm, type InviteCall, type InviteResult } from "../src/lib/team";
import { ROLES, ROLE_LABEL, type Role } from "../src/lib/roles";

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

// ── the team (dashboard Stage 5, migration 0045) ─────────────────────────────────────────────────────────────────────
/** A team form's state (useActionState): the outcome in one sentence, shown beside the form. `at` makes a repeat visible. */
export type TeamFormState = { status: "idle" } | { status: "ok" | "refused"; message: string; at: number };

/**
 * invite-member, called with the signed-in owner's OWN session token. getUser() first re-validates the session with Auth
 * (the proxy did too); the function validates the token again and the database checks the role and the company. The
 * dashboard holds no service key: the function's platform service role sends the email.
 */
async function invokeInvite(call: InviteCall): Promise<InviteResult> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const token = user ? ((await supabase.auth.getSession()).data.session?.access_token ?? null) : null;
  return callInviteMember(fetch, { url: process.env.NEXT_PUBLIC_SUPABASE_URL!, anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, token }, call);
}

function revalidateTeam(): void {
  revalidatePath("/team");
  revalidatePath("/activity");
}

/** Invite a teammate (the owner's act; the form posts an address and a role, judged by the database). */
export async function inviteAction(_prev: TeamFormState, formData: FormData): Promise<TeamFormState> {
  const input = readInviteForm(formData);
  if (!input) return { status: "refused", message: "Enter an email address and choose a role.", at: Date.now() };
  const r = await invokeInvite({ action: "invite", ...input });
  if (!r.ok) console.error("invite-member: the invitation was refused or failed");
  revalidateTeam();
  return { status: r.ok ? "ok" : "refused", message: r.message, at: Date.now() };
}

const TEAM_OPS = ["resend", "revoke", "role", "remove", "restore"] as const;
type TeamOp = (typeof TEAM_OPS)[number];
const isRole = (x: string): x is Role => (ROLES as readonly string[]).includes(x);

/**
 * One owner's act on a member or an invitation: resend (through invite-member), revoke an invitation, change a role,
 * remove or restore a member (the 0045 RPCs, as the owner — each checks the role, the company and the last-owner rule).
 * Everything posted is untrusted: the op is allowlisted, the ids are UUIDs, the role one of three; the database decides.
 */
export async function teamAction(_prev: TeamFormState, formData: FormData): Promise<TeamFormState> {
  const op = String(formData.get("op") ?? "") as TeamOp;
  const id = String(formData.get("id") ?? "").toLowerCase();
  const role = String(formData.get("role") ?? "");
  const done = (status: "ok" | "refused", message: string): TeamFormState => (revalidateTeam(), { status, message, at: Date.now() });
  if (!(TEAM_OPS as readonly string[]).includes(op) || !UUID_RE.test(id) || (op === "role" && !isRole(role))) {
    return { status: "refused", message: "The form could not be read — reload the page and try again.", at: Date.now() };
  }
  if (op === "resend") {
    const r = await invokeInvite({ action: "resend", invitation_id: id });
    return done(r.ok ? "ok" : "refused", r.message);
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } =
    op === "revoke" ? await supabase.rpc("revoke_invitation", { p_invitation_id: id })
    : op === "role" ? await supabase.rpc("set_member_role", { p_user_id: id, p_role: role })
    : op === "remove" ? await supabase.rpc("remove_member", { p_user_id: id })
    : await supabase.rpc("restore_member", { p_user_id: id });
  if (error) {
    console.error(`team ${op}: refused`, error.code, error.hint);
    return done("refused", describeTeamRefusal(error));
  }
  const changed = (data as { changed?: unknown } | null)?.changed !== false;
  const message =
    op === "revoke" ? "Invitation revoked. The link in that email no longer gives access."
    : op === "role" ? (changed ? `Role changed to ${ROLE_LABEL[role as Role]}. It applies from their next page.` : "That is already their role.")
    : op === "remove" ? (changed ? "Member removed. They lost access at once and their sessions were ended." : "That member was already removed.")
    : changed ? "Member restored. They can sign in again with their email." : "That member already has access.";
  return done("ok", message);
}
