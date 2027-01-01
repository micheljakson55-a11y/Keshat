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

echo "Deploying Worker (API + Durable Objects + static PWA, one origin)…"
OUT="$($WRANGLER deploy 2>&1 | tee /dev/stderr)"
URL="$(printf '%s\n' "$OUT" | grep -oE 'https://[A-Za-z0-9.-]+\.workers\.dev' | head -1 || true)"
if [ -n "$URL" ]; then
  echo "Deployed: $URL"
  echo "KESHAT_WORKER_URL=$URL" >> "${GITHUB_OUTPUT:-/dev/null}" || true
  for i in 1 2 3 4 5; do
    if curl -fsS "$URL/api/health"; then echo; echo "Health OK: $URL/api/health"; exit 0; fi
    echo "Health not ready yet (attempt $i), retrying…"; sleep 5
  done
  echo "::warning::Deploy finished but /api/health did not answer yet — check $URL manually."
else
  echo "::warning::Deploy finished; workers.dev URL not found in output — check the log above."
fi
