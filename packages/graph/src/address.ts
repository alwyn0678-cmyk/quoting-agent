/**
 * Extract the canonical address from an EmailInput.from. The poll builds "Name <addr>" with the REAL
 * address as the LAST <...> group (outlook.ts toInbound), and the display NAME is attacker-controlled
 * — so we take the LAST bracketed group, never the first. A spoofed name like 'x <evil@a.com>' cannot
 * redirect the reply (codex Gate-4 P2). Returns null if no valid address is present.
 * Fail closed (review R2 #10): an EMPTY last group (`Name <>` — toInbound's form for a message with no
 * valid sender address) or a stray `<`/`>` after it yields null — never an address found earlier in
 * the sender-controlled name. Mirrored by SQL public.send_to (migration 0031 — the recipient the
 * dashboard shows, the approval binds and claim_for_send returns; supabase/tests/review_r2_fingerprint.sql
 * checks the same input table) and apps/web sendRecipient (dashboard.test.ts asserts they agree).
 */
export function parseEmailAddress(from: string): string | null {
  const last = [...from.matchAll(/<([^<>]*)>/g)].at(-1);
  const rest = last ? from.slice((last.index ?? 0) + last[0].length) : from;
  if (/[<>]/.test(rest)) return null;
  const candidate = (last ? last[1]! : from).trim();
  return /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(candidate) ? candidate : null;
}
