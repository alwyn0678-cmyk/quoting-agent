// Local demo helper (not part of the build): create an auth user through the admin API and map its
// profile to the Linkport demo tenant, so a magic-link login surfaces the autonomously-processed
// quotes via RLS. Sign-up is closed (supabase/config.toml [auth] enable_signup = false), so this
// service_role path is how a reviewer is provisioned.
//
// An auth user that ALREADY exists for the address is refused by default: while sign-up was open,
// anyone could pre-register an address and wait for it to be mapped to a tenant (review M2). Check
// who created it (Supabase dashboard → Authentication → Users) and pass --allow-existing to map it.
import { createClient } from "@supabase/supabase-js";

const USAGE = `Usage: node --env-file=.env scripts/seed_demo_login.mjs <reviewer-email> [--allow-existing]
   or: QUOTEAGENT_REVIEWER_EMAIL=<reviewer-email> node --env-file=.env scripts/seed_demo_login.mjs [--allow-existing]`;

const args = process.argv.slice(2);
const allowExisting = args.includes("--allow-existing");
const unknownFlags = args.filter((a) => a.startsWith("-") && a !== "--allow-existing");
const positional = args.filter((a) => !a.startsWith("-"));
const email = (positional[0] ?? process.env.QUOTEAGENT_REVIEWER_EMAIL ?? "").trim();
if (unknownFlags.length > 0 || positional.length > 1 || !email) {
  console.error(USAGE);
  process.exit(2);
}
const LINKPORT = "11111111-1111-4111-8111-111111111111";

const url = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !serviceKey) {
  console.error("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY required");
  process.exit(1);
}

const admin = createClient(url, serviceKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

/** The existing auth user for an address — every page of the admin listing, not just the first. */
async function findUserByEmail(address) {
  const perPage = 1000;
  for (let page = 1; ; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
    if (error) throw error;
    const hit = data.users.find((u) => u.email?.toLowerCase() === address.toLowerCase());
    if (hit) return hit;
    if (data.users.length < perPage) return null;
  }
}

// Create first (admin API), so "already exists" is decided by the auth server, not a racy pre-check.
const { data: created, error: createErr } = await admin.auth.admin.createUser({ email, email_confirm: true });
let user;
if (!createErr) {
  user = created.user;
  console.log(`created user ${email}`);
} else if (createErr.code === "email_exists" || /already (been )?registered/i.test(createErr.message)) {
  if (!allowExisting) {
    console.error(
      `refusing: an auth user for ${email} already exists and was not created by this script. Verify who ` +
        `created it (Supabase dashboard → Authentication → Users), then re-run with --allow-existing to map it.`,
    );
    process.exit(1);
  }
  user = await findUserByEmail(email);
  if (!user) throw new Error(`auth reported ${email} as existing, but no such user was listed`);
  console.log(`user ${email} already exists (created ${user.created_at}) — mapping it (--allow-existing)`);
} else {
  throw createErr;
}

const { error: pErr } = await admin.from("profiles").upsert({ user_id: user.id, tenant_id: LINKPORT });
if (pErr) throw pErr;
console.log(`profile mapped: ${user.id} -> tenant ${LINKPORT} (Linkport demo)`);
