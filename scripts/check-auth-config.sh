#!/usr/bin/env bash
# READ-ONLY. Verify the hosted project's Auth settings that 0045's invitation binding REQUIRES
# (docs/setup/dashboard-stage5-deploy.md): sign-ups off, email confirmation on, anonymous sign-ins off, no OAuth / SSO,
# and the Invite user template linking to /auth/callback?token_hash=.
# One GET to the Management API (GET /v1/projects/{ref}/config/auth); nothing is written anywhere.
# Reads SUPABASE_PROJECT_REF + SUPABASE_ACCESS_TOKEN from .env (gitignored). The token never appears in a process's
# arguments: the shell's printf builtin writes the header to curl's stdin (-H @-). Prints only verdicts — never the token
# or the response body (it holds provider and SMTP settings). Exit 0 = every required setting holds.
# Usage: scripts/check-auth-config.sh
set -euo pipefail
cd "$(dirname "$0")/.."                             # repo root: always source THIS repo's .env, from any cwd
set -a; . ./.env; set +a
: "${SUPABASE_PROJECT_REF:?SUPABASE_PROJECT_REF missing from .env}"
: "${SUPABASE_ACCESS_TOKEN:?SUPABASE_ACCESS_TOKEN missing from .env}"
body=$(mktemp)
trap 'rm -f "$body"' EXIT
status=$(printf 'Authorization: Bearer %s\n' "$SUPABASE_ACCESS_TOKEN" | curl -s -H @- -o "$body" -w '%{http_code}' \
  "https://api.supabase.com/v1/projects/$SUPABASE_PROJECT_REF/config/auth")
case "$status" in
  2??) ;;
  *) echo "check-auth-config: FAILED — HTTP ${status:-?} from the Management API (body not shown)" >&2; exit 1 ;;
esac
node --import tsx scripts/check-auth-config.ts < "$body"
