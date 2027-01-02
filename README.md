# كشات — Keshat

كش (check) + كشتة (gathering with friends) — name chosen by Abdulrahman
2027-01-01. Arabic-first social chess. You don't just open a board — you sit at a **majlis
table** with friends: voice + text chat, spectating, rematches, and ratings,
in a PWA that works on any phone with no app-store install.

The goal: for Arabic-speaking players, feel **better than Chess.com/Lichess**
— not by out-featuring them, but by being social-first, Arabic-first (RTL,
Arabic UI copy, Arabic voice rooms), and light enough to run on free tiers.

> **Status: fully online at https://keshat.pages.dev** (clean public
> link; the client calls the Cloudflare Worker API cross-origin, Worker +
> D1 + Durable Objects behind it). The live site opens on a
> home page (previous games, stats, bottom navigation), has one clear
> play section, a consent-based takeback (تراجع) button, full-height
> chat, a layered charcoal/copper/sage palette, and dark/light themes
(settings «المظهر», dark default, warm-paper light, no-flash boot). Online tables
> (Durable Object per table, server-authoritative moves/clocks), guest
> identity + Glicko-2 ratings, invite links, text chat, quickmatch, and
> 1v1 WebRTC peer-to-peer voice are implemented and locally verified.
> Deploy = `docs/DEPLOY.md`
> (one Worker: API + DO + D1 + static PWA, free tiers). Google one-tap
> verification is implemented behind `GOOGLE_CLIENT_ID`; until the OAuth
> client is created it honestly returns `google_not_configured`.
> External reviewers: start with [`REVIEW.md`](REVIEW.md).

## Architecture

```
                        ┌──────────────────────────────────────────────┐
   Player's phone /     │              Cloudflare (free tier)          │
   laptop (PWA)         │                                              │
  ┌───────────────┐     │  ┌────────────────┐   ┌───────────────────┐  │
  │  PWA client   │────▶│  │ Cloudflare     │   │ Workers API       │  │
  │  (Vite + TS)  │HTTPS│  │ Pages (static) │   │ /api/*  (Phase 2) │  │
  │               │     │  └────────────────┘   └─────────┬─────────┘  │
  │  board, chat, │     │                                 │            │
  │  voice UI     │     │                    ┌────────────▼─────────┐  │
  │               │◀───▶│  WebSocket (wss)   │ Durable Object       │  │
  └───────┬───────┘     │  one per table     │ = one majlis table   │  │
          │             │                    │ authoritative moves, │  │
          │             │                    │ clocks, chat, seq #s │  │
          │             │                    └────────────┬─────────┘  │
          │             │                                 │ game end   │
          │             │                    ┌────────────▼─────────┐  │
          │             │                    │ D1 (SQLite)          │  │
          │             │                    │ users, ratings,      │  │
          │             │                    │ games/PGN, reports   │  │
          │             │                    └──────────────────────┘  │
          │             └──────────────────────────────────────────────┘
          │  WebRTC peer-to-peer audio (1v1, built): signaling relayed
          └─▶ through the table DO; free STUN, no media server.
              (LiveKit/TURN only later if carrier NATs demand it.)
```

Key ideas (detail in [`docs/architecture.md`](docs/architecture.md),
wire format in [`docs/protocol.md`](docs/protocol.md)):

- **One Durable Object per table/game.** A DO is a single-threaded,
  strongly-consistent mini-server with its own storage and WebSockets —
  exactly the shape of a chess table. It validates every move server-side
  (chess.js), owns the clocks, and assigns a sequence number to every event
  so clients can reconnect and resync.
- **D1 is the ledger, DOs are the live state.** Accounts, Glicko-2 ratings,
  finished games (PGN), and reports live in D1. Moves are buffered in the DO
  and written to D1 **once, at game end** — never one D1 write per move
  (see capacity math below).
- **Voice is 1v1 WebRTC peer-to-peer** (signaling via the table DO, free
  STUN) — no media-server cost. It can fail on symmetric-NAT/carrier
  networks; TURN/LiveKit is the later fix if real usage demands it.

## Repo structure

```
majlis-chess/
├── index.html              PWA entry page
├── public/                 manifest, icons, static assets
├── src/
│   ├── shared/             chess core shared by client (and later worker):
│   │                       types, game logic on top of chess.js, ratings math
│   ├── client/             PWA UI: board, tables, chat, i18n (Arabic-first RTL)
│   └── worker/             Workers API + Table Durable Object (deployed)
│       ├── index.ts        /api/* routes, auth, quickmatch, lobby
│       ├── table-core.ts   transport-agnostic table room logic
│       └── table-do.ts     Durable Object wrapper (hibernation, alarms)
├── db/
│   └── schema.sql          D1/SQLite schema (users, ratings, games, …)
├── docs/
│   ├── protocol.md         WebSocket protocol spec for tables
│   └── architecture.md     design decisions, scaling/cost, security
├── tests/                  vitest suites (core logic first)
├── package.json            vite + typescript + vitest + chess.js
├── tsconfig.json
└── vite.config.ts
```

## Run it

Requires Node.js (developed on Node 24). From this directory:

```bash
npm install        # once
npm run dev        # Vite dev server (client; online needs the Worker)
npm test           # vitest run — unit tests
npm run typecheck  # tsc --noEmit
npm run build      # typecheck + production build into dist/
npm run preview    # serve the production build locally
```

Deploy runbook: **`docs/DEPLOY.md`**. The Pages front door calls the
Worker (`/api/*` + Durable Objects + D1) cross-origin; the Worker allows
exactly that Origin.

## Roadmap

| Phase | What | Status |
|---|---|---|
| **0** | Prototype: board, 3 visual styles, playable vs. built-in opponent. Approved — "impressive, beyond expectations." | ✅ done |
| **1** | **Local foundation:** shared chess core, client PWA shell, tests, protocol + architecture docs, D1 schema. | ✅ done |
| **2** | **Backend:** Durable Object tables, server-authoritative moves/clocks; D1 guest-first accounts (**Google one-tap** saves progress, guest claimed in place), Glicko-2 ratings, history; invite link/code; text chat; reconnect/resync; quickmatch; lobby. | ✅ deployed |
| **3** | **Voice + spectating:** 1v1 **WebRTC P2P voice** (signaling via table DO, free STUN; symmetric-NAT may fail — TURN/LiveKit later), spectator seats with chat. Spectator voice listen-only later. | ✅ 1v1 built |
| **4** | **Polish:** anti-cheat hardening, moderation/reporting tools, tournaments/majlis leagues, performance + accessibility pass. **Monetization only later**, if real usage exists — never before. | planned |

**Access contract (Abdulrahman, 2027-01-01):** zero friction. Opening the
app lands on a respectable home page (previous games, stats); one big
«العب الآن» / Play now leads to the single play section, tables one tap,
invite is one tap (Web Share + copy-link fallback, WhatsApp-friendly) and a
friend opening the link lands straight at the table. **Guests get full
play** — play, chat, voice, everything. Google one-tap sign-in only saves
progress (التصنيف rating, history, name, settings) across devices; it never
gates anything, and sign-in is never faked before Phase 2.

**Abdulrahman's one setup step:** create the Google OAuth client and put
its **Client ID** (public; ID-token verification needs no secret) into
Cloudflare `GOOGLE_CLIENT_ID` — see `docs/DEPLOY.md`. No secret in chat/code.

## Free-tier capacity — honest math

Verified 2027-01-01: Cloudflare Workers/Durable Objects free tier =
**100,000 requests/day** (paid plan $5/mo when we outgrow it); LiveKit free =
**5,000 participant-minutes/month** (then $50/mo for 150,000).

What does 100k requests/day buy in chess games? It depends on how WebSocket
messages are counted, so we design for the pessimistic case and treat
anything better as headroom:

- A typical game ≈ 60–100 plies. Budget per game: ~2 connections/joins +
  ~80 move messages + ~20 chat/presence/draw/rematch messages ≈ **~100
  billable events**, if every message counted 1:1.
- Pessimistic: 100,000 ÷ 100 ≈ **~1,000 games/day** on the free tier.
  (Cloudflare's hibernation WebSocket API bills incoming messages at a
  reduced ratio, which would multiply this several-fold — we don't rely on
  it until measured in Phase 2.)
- Design rules that keep us inside the budget: **no per-second clock ticks**
  (server sends clock state on each move; clients interpolate locally),
  ping at most every 30 s, no polling anywhere, moves buffered in the DO
  and persisted to D1 once per finished game (D1 free-tier write limits
  would otherwise cap us near ~1,000 games/day on their own — re-verify
  current D1 limits before Phase 2).

Voice is the real constraint: 5,000 participant-min/month means, e.g.,
2 players talking through a 10-minute game = 20 participant-minutes →
**~250 voice games/month**; a full 4-person majlis table for 10 minutes =
40 → **~125/month**. So voice ships as an opt-in, capped feature in Phase 3
(e.g. voice only while seated, auto-off for spectators, monthly budget
guard in the Worker) — and the $50/mo LiveKit tier is a "we have real,
paying-scale usage" decision, not a launch cost.

**Paid triggers, in order:** Workers $5/mo when daily requests approach
100k; LiveKit $50/mo only if voice demand proves out. Nothing is spent
before those triggers are actually hit.

## Evolution update (2027-01-02) — implemented locally, NOT yet published

The following is built and verified **locally only**; it is **not** live at
keshat.pages.dev yet (the live site still serves the previous release).
Local verification: **318/318 tests**, typecheck and production build pass;
headless-Chromium visual QA at 412px (home/game/tables/learn/puzzle/
settings) + 320px home, no horizontal overflow (`qa/evo-*.png`).
Service worker: **keshat-v16** (`public/sw.js`).

- **التعلّم (Learn) academy**, lazy-loaded chunk: **240 real puzzles** from
  the Lichess open puzzle database (**CC0**, sampled 2027-01-02, four
  rating bands × 60; provenance in `src/client/academy-data.ts`), daily
  puzzle, band/theme filters, hints, solution reveal, local progress; plus
  **12 opening lessons** (standard main lines, original Arabic notes,
  every SAN move legality-checked in tests). Fifth bottom-nav item:
  الرئيسية · العب · التعلّم · الطاولات · الإعدادات.
- **Guest experience level:** onboarding asks beginner / intermediate /
  advanced; it seeds the initial rating **100 / 600 / 1200** (RD 350) for
  a brand-new guest (or brand-new Google account). Omitted = legacy 1500
  seed; invalid = `400 invalid_experience`. It never re-seeds or resets
  an existing account, and claiming a guest into Google preserves rating,
  experience and history exactly.
- **Automatic country flag:** derived server-side only from Cloudflare
  `request.cf.country` (guest create, Google auth, `GET`/`PATCH /api/me`);
  any client-sent `country` is ignored, and invalid/non-country values
  (`XX`, `T1`, absent) keep the stored value. No manual flag picker.
- **One unified rating (التصنيف العام):** the primary displayed rating is
  the unified `overall` Glicko-2 rating, moved by every rated game at any
  time control. Per-category ratings (bullet/blitz/rapid/classical) are
  kept as detail/compatibility only. Seat/host identity, `/api/me`
  (`rating` + `ratings.overall`) and `game_over`/`ratings_updated`
  payloads all carry the unified value (see `docs/protocol.md`).
- **Seat avatar:** seat identity carries `avatarUrl` (Google profile
  picture when signed in, `null` for guests) through the Worker → DO
  internal headers into snapshot/presence, so both players see it.
- **Deploy prerequisites (not done yet):** run the additive D1 migration
  in `db/schema.sql` **before or with** the deploy —
  `ALTER TABLE users ADD COLUMN experience TEXT CHECK (experience IN
  ('beginner','intermediate','advanced'));` (existing rows get `NULL` =
  legacy, ratings untouched; the Worker falls back to a column-less
  insert if ordering slips, but then level labels are not persisted).
  PNG icons (`public/icons/icon-*.png`, `logo-identity.png`) are binary
  assets: a text-only push cannot carry them — publish them as files or
  the deployed site keeps the old/missing icons.

## Licensing of assets

- **chess.js** — BSD-2-Clause. Our rules engine, client and (Phase 2) server.
- **Piece artwork: original**, drawn in-repo (`src/client/pieces.ts`) in
  classic Staunton-inspired shapes; default king/bishop have no cross.
  No cburnett/Chess.com/Lichess artwork is used.
- **Never Chess.com (or any commercial site's) artwork, sounds, or branding.**
  If an asset's licence isn't clearly free for our use, it doesn't ship.
- Our own code: published for review; no licence granted yet (`"private": true` in package.json prevents accidental npm publish).

## Project rules

1. **Zero spend until scale.** Free tiers first; every paid step needs a
   measured trigger (above) and Abdulrahman's explicit approval.
2. **Honest placeholders.** Stubs return `501` and say so; no fake accounts,
   fake ratings, fake online counts, or unwired features presented as
   working. If it isn't built, the UI/docs say it isn't built.
3. **Server is authoritative.** In online play the DO validates every move
   and owns both clocks; clients are renderers. (Local vs.-bot play is the
   only client-only mode, and it's labelled as such.)
4. **Arabic-first, not Arabic-also.** RTL layout, Arabic copy written
   natively, English as the second language — the reverse of every
   incumbent.
5. **Secrets never in code or chat** — `wrangler secret` / secure vault only
   (Phase 2+). See `docs/architecture.md` §Security.

---

## Growth & roadmap additions (2027-01-01 — inspiration research)

> Appended section from the inspiration/licence research pass. Full detail:
> [`docs/INSPIRATION-AND-SOURCES.md`](docs/INSPIRATION-AND-SOURCES.md) and
> [`docs/LICENSES.md`](docs/LICENSES.md). Nothing here changes the phases
> above; it fills them with verified, free-licensed fuel.

**The wedge:** everything Chess.com rations (puzzles, game review, coach,
insights) we give **free in Arabic** — unlimited puzzles from the Lichess
puzzle database (**CC0**), unlimited local analysis via Stockfish WASM on the
player's device (GPLv3, separate-worker recipe in the research doc), Arabic
opening names from lichess-org/chess-openings (**CC0**), and a social majlis
neither incumbent has: WhatsApp/QR table invites landing guests straight in
the chair, dialect voice rooms by country, kibitz spectating, rematch
rivalries, Ramadan-night arenas, shareable Arabic game cards.

**Roadmap additions by phase:**

- **Phase 2:** premoves, keyboard moves (incl. Arabic piece letters), zen
  mode, coordinates options, WhatsApp/QR table invites (qrcode, MIT),
  rematch series («الثأر»), dialect quick phrases, daily puzzle (CC0),
  Arabic SEO landing pages with playable board, PWA install prompt *after*
  first finished game, bot personalities on our own engine.
- **Phase 3:** spectator kibitz (text free, voice capped), majlis rooms by
  country/dialect, Watch lobby (liveliest table), friends/challenges/
  presence, shareable game image/PGN cards, activity streaks, opt-in
  notifications asked in-context (never on load).
- **Phase 4:** Stockfish analysis board + Arabic game review/coach phrases,
  rated/themed puzzles + Streak/Storm/Racer from CC0 data, opening explorer
  (CC0 names + Arabic names), arena tournaments + majlis leagues, insights,
  tablebase in analysis, original calligraphy piece set (default: no cross
  on bishop/king).
- **Phase 4+:** studies/classroom tables, Swiss, simuls, blindfold +
  coordinates trainer, Arabic lessons path.

**Licence headlines** (detail + blocklist in `docs/LICENSES.md`): chess.js
BSD-2; puzzle/opening data CC0; cburnett pieces BSD-3 **only when taken from
Wikimedia Commons** (Lichess's copies are GPLv2+); many Lichess piece/sound
sets are CC BY-NC-SA or non-free — blocklisted; **never Chess.com art,
sounds, or names**; no AGPL components unless we explicitly choose to
open-source. Current board glyphs and oscillator sounds are original.
