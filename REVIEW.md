# Review guide — كشات Keshat

You are reviewing **Keshat**, an Arabic-first social chess PWA.
Live (full online): https://keshat.pages.dev

كشات = كش (check) + كشتة (a gathering with friends). The idea: chess for
Arabic speakers that feels like sitting at a majlis table with friends —
voice + text chat, invite links, ratings — instead of a lonely board.
Arabic RTL is the primary interface; English is the second language.

## What exists today

- **Home page first** (not straight into a game): player chip (name, flag,
  التصنيف rating), previous games, stats, bottom navigation
  (الرئيسية · العب · التعلّم · الطاولات · الإعدادات — التعلّم is part of
  the unpublished evolution update below). One clear play section.
- **Guest-first access contract:** guests get FULL play, chat and voice.
  Sign-in only saves progress (rating, history, name, settings) and never
  gates anything. Invite link `/?table=CODE` lands a friend straight at
  the table.
- **Game screen:** edge-to-edge board (Andalus wooden-style default),
  original piece artwork (classic Staunton-inspired shapes drawn in-repo;
  default king/bishop have **no cross** — a standing product rule),
  player rows with flag + Arabic التصنيف, captured pieces/material, big
  clocks, move strip, animations.
- **Takeback (تراجع)** instead of a draw button: press it and the opponent
  is asked «هل تسمح لخصمك أن يتراجع عن النقلة؟» — consent rewinds the
  move (1 ply or a full round) with both clocks restored; refusal rejects.
  Draw offers live in the ⋯ menu.
- **Voice:** one centre button, press = on, press again = mute, in place
  (never navigates). Online it is 1v1 WebRTC peer-to-peer audio with
  signaling relayed through the table server.
- **Chat:** full-height, quick phrases above a sticky input; after sending
  on touch devices the keyboard dismisses itself.
- **Modes:** online quickmatch/tables, vs built-in bot (~800/1300/1800),
  local two-player. Time controls 1+0 … 10+5 and no-clock.
- **Ratings:** Glicko-2 internally. Live release: per time-control
  category. Evolution update (local, unpublished): one **unified overall
  rating** (التصنيف العام) as the primary display, categories as detail.
- **Design:** charcoal layered surfaces with warm copper accents and a
  soft sage-green primary; large, clear, high-contrast type
  (accessibility is a real requirement, not a nicety).
  Dark/light themes (settings «المظهر», dark default; warm-paper light
  theme, board styles unchanged, theme resolved pre-paint to avoid flash).

## Honest status

- The **full app is live** at keshat.pages.dev: play vs bot / local,
  plus real online tables/invites/voice. The Pages host is the clean
  public front door; the client calls the Worker API cross-origin
  (Worker allows exactly that Origin).
- The **online backend is deployed** (GitHub Actions on push to main):
  one Cloudflare Worker serving the PWA + `/api/*` + one Durable Object
  per table + D1 (SQLite). Server-authoritative moves/clocks, invite
  codes, quickmatch, chat, reconnect/resync, takeback protocol, ratings
  persisted at game end. Deploy runbook: `docs/DEPLOY.md`.
- **Google one-tap sign-in** is implemented (JWKS/RS256 ID-token
  verification, guest claimed in place) behind `GOOGLE_CLIENT_ID`.
  Unset, it honestly returns `google_not_configured` — never faked.
  Only the public Client ID is needed; no secret.
- Free-tier constraint throughout: zero spend until measured scale
  triggers (see README capacity math).
- **Evolution update (2027-01-02) is implemented locally and NOT yet
  published** — do not expect it on the live site. It adds: التعلّم
  academy (lazy chunk; **240 Lichess CC0 puzzles** in 4 rating bands +
  daily puzzle + **12 opening lessons** with original Arabic notes),
  guest onboarding experience level seeding the initial rating
  (beginner/intermediate/advanced = **100/600/1200**, RD 350; omitted =
  legacy 1500; never re-seeds an existing account; Google claim
  preserves rating/experience/history), automatic country flag from
  Cloudflare `request.cf.country` only (client-sent country ignored;
  `XX`/`T1`/absent keeps stored value), one unified overall rating as
  the primary payload everywhere (seat/host, `/api/me`, `game_over`),
  and `avatarUrl` on seat identity. Service worker **keshat-v16**.
  Verified locally: **318/318 tests**, typecheck + build pass, 412px
  visual QA (`qa/evo-*.png`, no horizontal overflow).
  **Before/with deploy:** run the additive D1 migration
  `ALTER TABLE users ADD COLUMN experience TEXT CHECK (experience IN
  ('beginner','intermediate','advanced'));` (see `db/schema.sql`;
  Worker falls back to a column-less insert if it has not run, but
  level labels then are not persisted). PNG icons are binary — a
  text-only push cannot carry `public/icons/*.png`; publish as files.

## Architecture map

```
index.html            PWA entry (Arabic RTL boot screen)
public/               manifest.webmanifest, sw.js (service worker), icons
src/client/           PWA UI (vanilla TS, no framework)
  main.ts             app shell, sections, board, game UI (large file)
  online.ts           online client: guest identity, tables, WebSocket
  voice.ts            WebRTC peer voice + mute/speaking state
  pieces.ts           original SVG piece sets
  i18n.ts             Arabic-first strings + English
  profile.ts          local guest profile/history store
  bot.ts, openings.ts, sound.ts, countries.ts, brand.ts
src/shared/           chess core shared by client AND server
  game.ts             authoritative state machine on chess.js
  clock.ts, rating.ts (Glicko-2), types.ts
src/worker/           Cloudflare Worker backend (deployed)
  index.ts            /api/* routes, auth, quickmatch, lobby
  table-core.ts       transport-agnostic table room logic
  table-do.ts         Durable Object wrapper (hibernation, alarms)
  store.ts            D1 store + in-memory store for tests
  auth.ts             tokens (SHA-256 at rest), Google verification
db/schema.sql         D1/SQLite schema
tests/                vitest suites (core, online, takeback, SW, edges)
docs/                 protocol.md (wire format), architecture.md,
                      DEPLOY.md, LICENSES.md, INSPIRATION-AND-SOURCES.md
wrangler.toml         Worker + DO + D1 + static assets config (no secrets)
```

## Run it

Requires Node.js (developed on Node 24).

```bash
npm install
npm test           # vitest — full suite
npm run typecheck  # tsc --noEmit (strict)
npm run dev        # Vite dev server (client; online needs the Worker)
npm run build      # typecheck + production build into dist/
```

Note: PNG PWA icons (`public/icons/icon-*.png`, app icon = flat half-ivory/
half-black king) and `public/icons/logo-identity.png` (site identity beside
the كشات wordmark) are binary assets; text-only pushes cannot carry them, so
they must be uploaded to the repo as files.

## Merged from external review (2027-01-01, AI Studio commit 902dce4)

Adopted/adapted: single-use WS tickets, security headers, bounded streaming
body parsing, logout/revoke-all, moderation reports + mute-opponent UI,
server game history API/UI, draw re-offer cooldown, connection caps,
reduced D1 meta writes, DO persist-failure recovery, SW never caches /api,
CI workflow, .env.example. Rejected: Express/ws `server.ts` production path
+ bun.lock + port-3000 vite config (conflicts with free Cloudflare
Worker/DO deploy; npm stays). Second AI Studio commit dc009b0 (light/dark
theme) then taken IN FULL at the owner's direction («خذ نسختهم وضيفه
بالكامل»): their styles.css (3,045 lines), index.html, i18n.ts and
main.ts verbatim — colours, navigation, transitions, spacing and their
smaller base type included. Our merged features (WS tickets, moderation,
takeback, voice toggle, chat keyboard-drop, hint/focus, flags) were
verified present in that base; no breakage fixes were needed (no
horizontal overflow 320–1280, 231/231 tests). SW keshat-v15.

## Known limitations (please verify / challenge these)

- Two-real-device voice, carrier-NAT behaviour
  (STUN-only P2P can fail on symmetric NAT — no TURN yet), and install
  prompts are unverified on real devices.
- Guest identity lives in browser storage; clearing it loses the guest
  account until Google sign-in claims it. Guest + existing Google
  histories are not merged.
- Per-IP rate limits are per-isolate best-effort. Spectator voice is not implemented (chat only).
- `src/client/main.ts` is large and framework-free; state management is
  hand-rolled. The hint/eval is a small built-in estimator, honestly
  labelled — no Stockfish yet.
- Previous-games history stores summaries, not PGNs, so tap-to-review is
  limited.

## What we want from your review

Concrete, file-and-line findings, prioritised by severity. Especially:

1. **Correctness** — chess rules/clock races (flag-fall vs move arrival),
   takeback rewind + clock restore, reconnect/resync, rating math,
   corrupt-state handling.
2. **Security** — auth/token handling, WebSocket validation, rate limits,
   chat abuse, anything client-trusted that shouldn't be.
3. **Mobile UX** — layout stability across phone widths (320–430px),
   no horizontal overflow/shift, touch targets, keyboard behaviour,
   transitions, PWA install/offline behaviour.
4. **Performance** — bundle size, render/animation cost, service-worker
   caching correctness, free-tier request budget.
5. **Accessibility** — large clear high-contrast text usability, focus states, reduced motion, screen-reader basics.
6. **Arabic RTL** — bidi correctness (names, numbers, SAN moves), Arabic
   copy quality, Arabic-Indic numerals, flag/name rendering.

Constraints to respect in suggestions: zero-spend/free tiers, guest-first
(no sign-in walls), original artwork only (never copy Chess.com/Lichess
assets), no cross on the default king/bishop, honest placeholders
(nothing fake presented as working).
