# Keshat — Deploy Runbook (Phase 2)

Approved by Abdulrahman 2027-01-01 («أنشر كشات اون لاين»). Everything runs
on Cloudflare **free tiers**; no step below spends money. If any dashboard
screen asks for a paid plan, stop — the free path exists.

## Topology (why one Worker, not Pages + Worker)

One Worker serves the whole origin:

| Path | Served by |
|---|---|
| `/api/*` (REST + table WebSockets) | Workers API + Table Durable Objects (`src/worker/`) |
| everything else | static PWA from `dist/` (Workers Static Assets) |

Same origin = invite links (`https://<host>/?table=CODE`) just work,
WebSockets need no CORS, guest tokens stay first-party. Cloudflare Pages
alone cannot host Durable Objects, and routing `/api/*` from Pages to a
separate Worker needs a custom domain — so the single-Worker topology is
the free, no-domain path. A static-only Pages deploy (bot play) can exist
in parallel as a fallback; the Worker deploy is the real multiplayer one.

Voice is **1v1 WebRTC peer-to-peer** (signaling relayed through the table
Durable Object, free public STUN). No LiveKit account, no per-minute cost.
Honest limit: some symmetric-NAT networks block direct P2P and voice will
fail there (chat still works) until a TURN server / LiveKit is added later.

## Recommended: one-click deploy via GitHub Actions (turnkey)

The workflow `.github/workflows/deploy.yml` + `scripts/ci-deploy.sh` does
everything: tests, build, creates the D1 database if it does not exist
(idempotent — re-runs reuse it), injects its id into `wrangler.toml`
inside CI only, applies `db/schema.sql`, deploys the Worker, and checks
`/api/health`. No local wrangler login needed.

**Abdulrahman's exact steps (once, ~3 minutes):**

1. Cloudflare dashboard → profile icon → **My Profile → API Tokens →
   Create Token** → use template **“Edit Cloudflare Workers”** → Continue
   → Create Token → copy the token (shown once; never paste it in chat).
   This template covers Workers + Durable Objects + D1 on the free plan.
2. GitHub repo `micheljakson55-a11y/Keshat` → **Settings → Secrets and
   variables → Actions → New repository secret**, add two secrets:
   - `CLOUDFLARE_API_TOKEN` = the token from step 1
   - `CLOUDFLARE_ACCOUNT_ID` = Cloudflare dashboard → **Workers & Pages**
     → right sidebar **Account ID**
3. GitHub → **Actions** tab → **Deploy Keshat online** → **Run workflow**.
   The run summary prints the live Worker URL + health link.

After that, **every push to `main` redeploys automatically**. Until the
secrets exist the workflow skips cleanly (green, with a notice).

### Final URL decision

- **Public link to share: `https://keshat.pages.dev`** — clean front
  door, full online. The client there calls the Worker API cross-origin
  (`apiBaseForHost` in `src/client/online.ts`); the Worker allows exactly
  that Origin (`ALLOWED_ORIGIN` in `wrangler.toml`). Invite links
  `https://keshat.pages.dev/?table=CODE` just work.
- The Worker origin `https://keshat.<account-subdomain>.workers.dev`
  serves the same app + `/api` same-origin and keeps working, but it is
  not the link to share (account name in the URL).
- CI deploys both on every push to `main` (`scripts/ci-deploy.sh`:
  Worker, then `wrangler pages deploy dist --project-name=keshat`).
- Later option (needs a domain, his approval): route `keshat.<domain>`
  to the Worker and retire the Pages mirror.

## Manual alternative (local wrangler)


Prereqs: Node 20+, a Cloudflare account (free), `npx wrangler login`
(browser OAuth — Abdulrahman approves; no password in chat, ever).

```bash
cd ~/workspace/majlis-chess
npm install
npm test            # all green before any deploy
npm run build       # -> dist/

# 1. Create the D1 database (free) and paste the printed database_id
#    into wrangler.toml [[d1_databases]] database_id.
npx wrangler d1 create keshat-db

# 2. Apply the schema to the remote D1.
npx wrangler d1 execute keshat-db --remote --file=db/schema.sql

# 3. Deploy Worker + Durable Objects + static assets.
npx wrangler deploy
```

Result: `https://keshat.<account-subdomain>.workers.dev` — app, API,
tables, chat, voice signaling, ratings, all live. Verify:

```bash
curl https://keshat.<subdomain>.workers.dev/api/health
# {"ok":true,"service":"keshat",...}
```

Then open the URL on two phones/browsers: create a table on one, open the
invite link on the other, play a few moves, chat, try voice.

## Google one-tap sign-in (Abdulrahman's step, optional, later)

Guest play is **full play** (play/chat/voice/rating) without this. Google
sign-in only saves progress across devices. Until configured, the endpoint
honestly returns `google_not_configured` and the UI says so — never faked.

1. Google Cloud Console → APIs & Services → Credentials → Create OAuth
   client ID → **Web application**.
2. Authorized JavaScript origins: `https://keshat.<subdomain>.workers.dev`
   (and the custom domain later, if any).
3. Copy the **Client ID** (public identifier, ends in
   `.apps.googleusercontent.com`). ID-token verification needs **no client
   secret** — do not paste any secret into chat or code.
4. Set it in Cloudflare: dashboard → Workers → keshat → Settings →
   Variables → `GOOGLE_CLIENT_ID` = the client id → Deploy. (Or edit
   `[vars]` in `wrangler.toml` and `npx wrangler deploy`.)
5. Client Google button wiring ships behind the same client id; guest
   identity is claimed in place on first Google sign-in (rating/history
   survive).

## Every later deploy

```bash
npm test && npm run build && npx wrangler deploy
```

Schema changes: add a new `db/migrations/NNNN_*.sql`, apply with
`npx wrangler d1 execute keshat-db --remote --file=db/migrations/NNNN_*.sql`
**before** deploying code that needs it. `db/schema.sql` stays the
fresh-install source of truth.

## Rollback

- Code: dashboard → Workers → keshat → Deployments → previous version →
  Rollback. Or `npx wrangler rollback`.
- Data: D1 is only written at game end / account events; a code rollback
  does not need a data rollback unless a migration was destructive
  (avoid destructive migrations; additive only).
- Static fallback: the Pages static build keeps bot play available even if
  the Worker is down; the client shows an honest Arabic offline note for
  online tables instead of fake tables.

## Free-tier ceilings (honest)

- Workers/DO free: ~100k requests/day. WebSocket hibernation keeps idle
  tables near-free; a chess game is dozens of messages, not thousands.
  Rough headroom: hundreds–~1,000 games/day before the $5/mo Workers Paid
  conversation (Abdulrahman's explicit approval required, never automatic).
- D1 free: writes happen once per finished game + account events, not per
  move — years of majlis-scale headroom.
- Voice P2P: $0 forever for 1v1; symmetric-NAT failures are the price.
  TURN/LiveKit is the later fix if voice demand proves out.
- Guest identity lives in a device token: clearing browser storage loses
  the guest rating/history until Google sign-in claims it. The UI says so
  plainly; sign-in is the save button, never a gate.

## Local dev

```bash
npm run dev                 # Vite client (bot/local; /api absent -> honest offline note)
npx wrangler dev            # Worker + DO + local D1 + assets (needs wrangler)
npm test                    # unit + two-client online simulation (no Cloudflare needed)
```
