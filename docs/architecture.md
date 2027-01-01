# Keshat — Architecture

**Status: Phase 2 built (2027-01-01), deploy approved.** As-built stack:
**one Cloudflare Worker** serving static PWA assets + `/api/*` +
**Durable Objects** (one per table, WebSocket, server-authoritative) +
**D1** (accounts/ratings/history) + **WebRTC P2P voice** (1v1, signaling
via the table DO, free STUN; LiveKit/TURN deferred until NAT failures or
spectator voice demand it). Deploy: `docs/DEPLOY.md`. Original reasoning
below stands; Pages was dropped because it cannot host Durable Objects
and `/api` routing to a separate Worker needs a custom domain.
Free tiers verified 2027-01-01: Workers/DO 100k requests/day free, paid
$5/mo; LiveKit 5,000 participant-min/month free, then $50/mo for 150,000.

## Why a Durable Object per table

A chess table is a small, stateful, strongly-consistent, real-time thing:
two seats, one position, two clocks, a chat log, a handful of spectators.
That is precisely a Durable Object:

- **Single-threaded per table** → no locks, no race between "both players
  moved at once", move ordering is simply arrival order. Sequence numbers
  (`protocol.md` §6) fall out naturally.
- **WebSocket hibernation** → idle tables (waiting for a friend, long think)
  cost ~nothing; the DO wakes on message/alarm. This is what makes the
  free tier viable (see README capacity math).
- **Own storage** → live game state, replay log, and buffered moves survive
  eviction/restarts without touching D1 mid-game.
- **Alarms** → flag-fall adjudication, idle-table cleanup, rematch-window
  expiry, disconnect grace — all scheduled inside the table that owns them.
- **Scales by table, not by server** → 10 tables or 10,000, each is
  independent; there's no central game server to size, patch, or lose.

Alternatives rejected: a long-running Node/WebSocket server (needs a paid
always-on host, manual scaling, breaks zero-spend); Firebase/Supabase
realtime (weaker fit for authoritative move validation + clocks, another
vendor's auth/pricing gravity); peer-to-peer (no authority → cheating and
clock disputes by design).

## D1 vs. Durable Object storage — the split

| Data | Lives in | Why |
|---|---|---|
| Live position, clocks, seats, chat (recent), replay log, buffered moves | **Table DO storage** | Hot, per-table, strongly consistent, written every move — must not consume D1 write budget. |
| Users, credentials/sessions, ratings, finished games + PGN, reports | **D1** (`db/schema.sql`) | Queried across tables (profiles, leaderboards, history); written once per game/account event. |
| Table directory (open public tables, join codes) | **D1 `tables_meta`** (Phase 2) | Lobby listing is a cross-table query; rows are small and short-lived, cleaned on close. |
| Voice rooms | **LiveKit** (Phase 3) | Media is their problem; we only mint scoped tokens. |

The one write that matters: **at game end, the DO writes the finished game
(one `games` row incl. PGN + one `moves` batch or PGN-only, and rating
updates) to D1, once.** Buffering moves in the DO instead of writing each
ply to D1 is the difference between ~1,000 and ~80,000 games/day of D1
write headroom. (Exact current D1 free limits to be re-verified at Phase 2
start; the design doesn't depend on the precise numbers.)

Failure handling: if the D1 write at game end fails, the DO keeps the result
in its storage and retries with backoff (alarm); players already have their
`game_over` — ratings may lag, shown honestly as pending, never faked.

## Ratings — Glicko-2 per category

- **Categories:** bullet, blitz, rapid, classical (by time control), plus
  `casual` unrated. Each category has its own rating row per user
  (`ratings` table: `rating`, `rd`, `volatility`, games/wins/draws/losses).
- **Glicko-2** over Elo: it models uncertainty (RD), so new/returning
  players' ratings move fast and regulars' move slowly — important for a
  small community where people play in bursts. Starting point 1500, RD 350.
- **Update flow:** game ends in DO → Worker/DO computes new Glicko-2 values
  for both players (shared core math, unit-tested) → single D1 transaction
  updates both `ratings` rows + inserts `games` row → `game_over` /
  `ratings_updated` carries before/after to clients.
- **Rated eligibility:** guests are full players (Abdulrahman, 2027-01-01):
  play, chat and voice are never gated behind sign-in, and a guest's
  التصنيف (rating) counts and is tracked like anyone's. Google sign-in's
  only job is **saving progress** — rating, history, name, settings —
  across devices. Minimum time control for rated: 1+0 bullet and up;
  untimed is always casual.
- Rating periods: Glicko-2 is applied per game (treating each game as its
  own period) — standard practice for online chess at our scale; RD decay
  for inactivity applied lazily on read/next game.

## Accounts & auth plan

Guest-first, because a majlis link should just work:

1. **Guest (Phase 2, day one):** `POST /api/guest` issues an opaque token +
   `guest:<id>` identity with a chosen display name. Stored on-device.
   Guests can create/join tables, play, type in chat and speak in voice —
   **full play, nothing gated**. No email, no password, no friction.
   Opening the app lands in a playable game; «العب الآن» (Play now) and
   one-tap table sitting are the only paths needed. An invite link
   (Web Share / WhatsApp-friendly) drops a friend straight at the table,
   guest-playable immediately.
2. **Account (Phase 2): Google one-tap sign-in** — decided by Abdulrahman
   2027-01-01 (over email code / username+password). Google Identity
   Services on the client, ID token verified in the Worker against Google's
   JWKS; `users.google_sub` (stable subject id) is the identity key, email /
   display name / avatar taken from the Google profile. No passwords stored.
   Session = short-lived JWT access token + rotating refresh token (hashed
   in D1 `sessions`). Setup is Abdulrahman's one step later: create the
   Google OAuth client and enter its secret directly in Cloudflare —
   never in chat, never in code.
3. **Guest upgrade:** Google sign-in while holding a guest token **claims** the
   guest identity: guest's game history and name move to the new account
   (`users.guest_claimed_from`). Nobody loses their majlis history for
   signing up late.
4. Usernames unique, Arabic display names fully supported (username itself
   ASCII slug for URLs; display name free-form Unicode).
5. **Country flag** beside the name (`users.country_code`, ISO alpha-2):
   chosen by the player, changeable anytime, guests included, no flag
   until chosen (never guessed). Bundled flag-icons SVGs (MIT), lazy per
   flag — no flag emoji (Windows) and no CDN (offline PWA).

## PWA & offline strategy

- Installable PWA (manifest + service worker), Arabic-first RTL, works on
  Android/iPhone/laptop browsers — no app stores, no review queues, no fees.
- **Offline:** app shell + board + vs.-built-in-opponent + reviewing your
  past games (cached) work fully offline. Online tables obviously need the
  network; the client queues nothing game-critical offline (a move you
  "made" offline was never made — server authority), but reconnect/resync
  (`protocol.md` §6) makes drops painless.
- Assets are small (cburnett SVG pieces, no heavy frameworks) — first load
  fast on weak connections, which matters for our audience.
- Service worker: cache-first for shell/assets with versioned caches,
  network-first for API; never cache WebSocket or auth responses.

## Scaling & cost — free → paid triggers

| Stage | Trigger (measured, not vibes) | Cost | What changes |
|---|---|---|---|
| Launch (Phase 2–3) | — | **$0** | Pages + Workers/DO free (100k req/day), D1 free, LiveKit free 5k participant-min/mo. Voice capped/opt-in. |
| Growing | Daily requests regularly > ~70k, or DO/D1 limits in sight | **$5/mo** Workers Paid | Request ceiling effectively gone at our scale; same architecture, no rewrite. |
| Voice proves out | Voice budget exhausted monthly with real demand | **+$50/mo** LiveKit (150k min) | Voice caps raised; still opt-in per table. |
| Real scale | Thousands of daily games, abuse/moderation load | TBD, revenue first | Read replicas/caching for lobby, dedicated anti-cheat review, possibly a domain (~$10/yr) — each its own decision. |

Capacity estimate and the design rules that protect the free tier (no clock
ticks, no polling, buffered D1 writes) are in the README. Every paid step
needs Abdulrahman's explicit approval; nothing auto-upgrades.

## Security notes

- **Secrets via `wrangler secret`** (JWT signing key, LiveKit API secret,
  magic-link mail key) — never in code, never in git, never in chat.
  `.env*` and `.wrangler/` are gitignored. Rotating a secret must not
  require a code change.
- **Server-authoritative everything** (moves, clocks, seats, ratings);
  client input is untrusted: validate types/ranges, cap sizes, rate-limit
  (`protocol.md` §8). Identity comes from verified tokens, never from
  message payloads.
- **Tokens:** short-lived JWTs, refresh tokens hashed at rest in D1,
  guest tokens opaque + revocable. `wss://`/`https://` only in production.
- **Chat safety:** plain text only, escaped rendering, report/block from
  accounts day one (`reports` table), anon spectators can't chat.
- **Privacy:** collect the minimum (email only if they sign up; no tracking
  SDKs, no ads). Game/chat data retention decided before launch and stated
  plainly in Arabic + English.
- **Abuse economics:** free tiers are also a DoS budget — Worker-level rate
  limits on guest creation, table creation, and join attempts protect both
  the bill ($0) and real players.

## Open decisions for Phase 2 start

1. ~~Auth method~~ — decided: Google one-tap (2027-01-01).
2. Exact time-control presets + which start clocks immediately.
3. Lobby: public table list in v1, or link/code-only majlis first?
4. Re-verify D1/DO free-tier numbers and WebSocket billing ratio with a
   measured load test before promising capacity anywhere.
