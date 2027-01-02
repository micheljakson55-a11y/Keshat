#!/usr/bin/env bash
# Keshat online deploy (CI): idempotent D1 create + schema + Worker deploy.
# Requires env: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID.
# Safe to re-run: existing D1 is reused, schema is IF NOT EXISTS, and the
# database_id is injected into wrangler.toml only inside the CI checkout.
set -euo pipefail

WRANGLER="npx --yes wrangler@^4"
DB_NAME="keshat-db"

d1_id() {
  $WRANGLER d1 list --json 2>/dev/null | node -e '
    let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>{
      try { const rows=JSON.parse(s);
        const row=(Array.isArray(rows)?rows:[]).find(r=>r.name===process.argv[1]);
        if (row) process.stdout.write(row.uuid||row.id||"");
      } catch { /* not created yet */ }
    });' "$DB_NAME"
}

ID="$(d1_id || true)"
if [ -z "$ID" ]; then
  echo "Creating D1 database $DB_NAME (free tier)…"
  $WRANGLER d1 create "$DB_NAME"
  ID="$(d1_id)"
fi
if [ -z "$ID" ]; then
  echo "::error::Could not resolve D1 database id for $DB_NAME" >&2
  exit 1
fi
echo "D1 $DB_NAME id resolved."

# Inject the real id into the CI copy of wrangler.toml (never committed back).
node -e '
  const fs=require("fs");
  let t=fs.readFileSync("wrangler.toml","utf8");
  t=t.replace(/database_id\s*=\s*"[^"]*"/, `database_id = "${process.argv[1]}"`);
  fs.writeFileSync("wrangler.toml",t);
' "$ID"

echo "Applying schema (idempotent)…"
$WRANGLER d1 execute "$DB_NAME" --remote --file=db/schema.sql --yes

# Migration: users.experience on databases created before Stage 3.
HAS_EXP="$($WRANGLER d1 execute "$DB_NAME" --remote --json --command="SELECT COUNT(*) AS n FROM pragma_table_info('users') WHERE name='experience';" 2>/dev/null | grep -oE '"n": ?[0-9]+' | grep -oE '[0-9]+' | head -1 || true)"
if [ "$HAS_EXP" != "1" ]; then
  echo "Migrating: adding users.experience column…"
  $WRANGLER d1 execute "$DB_NAME" --remote --yes --command="ALTER TABLE users ADD COLUMN experience TEXT CHECK (experience IN ('beginner', 'intermediate', 'advanced'));"
fi

echo "Deploying Worker (API + Durable Objects + static PWA, one origin)…"
OUT="$($WRANGLER deploy 2>&1 | tee /dev/stderr)"
URL="$(printf '%s\n' "$OUT" | grep -oE 'https://[A-Za-z0-9.-]+\.workers\.dev' | head -1 || true)"
if [ -n "$URL" ]; then
  echo "Deployed: $URL"
  echo "KESHAT_WORKER_URL=$URL" >> "${GITHUB_OUTPUT:-/dev/null}" || true
  HEALTH_OK=""
  for i in 1 2 3 4 5; do
    if curl -fsS "$URL/api/health"; then echo; echo "Health OK: $URL/api/health"; HEALTH_OK=1; break; fi
    echo "Health not ready yet (attempt $i), retrying…"; sleep 5
  done
  if [ -z "$HEALTH_OK" ]; then
    echo "::warning::Deploy finished but /api/health did not answer yet — check $URL manually."
  fi
else
  echo "::warning::Deploy finished; workers.dev URL not found in output — check the log above."
fi

# Public front door: same build on Pages (clean keshat.pages.dev link).
# The client calls the Worker API cross-origin from that host.
echo "Deploying Pages front door (keshat.pages.dev)…"
$WRANGLER pages deploy dist --project-name=keshat --branch=main
curl -fsS -o /dev/null -w "Pages front door HTTP %{http_code}\n" https://keshat.pages.dev/ || \
  echo "::warning::Pages deployed but https://keshat.pages.dev/ did not answer yet."
echo "KESHAT_PUBLIC_URL=https://keshat.pages.dev" >> "${GITHUB_OUTPUT:-/dev/null}" || true
