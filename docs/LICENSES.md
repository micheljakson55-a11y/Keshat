# Licences — كشات (Keshat)

Every asset/library we use or plan to use, its licence, and our obligations.
**Rule: if a licence isn't clearly free for our use, it doesn't ship.**
Verified 2027-01-01 from the sources cited. **UNVERIFIED** = do not rely on
it until checked. This is engineering research, not legal advice.

Our own code is a private project for now (`"private": true`). Nothing below
forces us to open-source it **provided** the separation rules for GPL/AGPL
components are followed (see Stockfish §3 and the AGPL warning §5).

---

## 1. In use today (Phase 0–1)

| Component | Licence (verified) | Obligations | Source |
|---|---|---|---|
| flag-icons 7.10.0 (country flag SVGs, lazy-loaded per flag) | **MIT** (npm registry metadata, checked 2027-01-01) | Keep copyright + licence notice | https://www.npmjs.com/package/flag-icons |
| chess.js (rules engine, client; server in Phase 2) | **BSD-2-Clause** | Keep copyright + licence notice in distributions | https://github.com/jhlywa/chess.js/ |
| Vite (build) | MIT | Keep notice | https://openapps.pro/packages?kind=tool (secondary; re-verify in repo LICENSE at upgrade) |
| TypeScript (build) | Apache-2.0 | Keep notice | same as above (secondary) |
| Vitest (tests, dev only) | MIT | Keep notice; not shipped to users | https://opensourcedex.com/tool/vitest (secondary) |
| Piece glyphs ♚♛♜♝♞♟ (current board) | Unicode characters rendered by the user's system font — no asset shipped | None | `src/client/main.ts` |
| Sound effects (current) | **Original** — WebAudio oscillators, no audio files | None; ours | `src/client/sound.ts` |
| Icons/manifest artwork | Original project artwork (verify provenance before launch — **UNVERIFIED** here) | Confirm drawn by us / generated for us | `public/icons/` |

> Correction to earlier shorthand: the cburnett set is **not** simply
> "BSD/GPL" everywhere — provenance decides the licence. See §2. The README's
> licensing section should be read with §2 of this file.

## 2. Piece sets — allowlist and blocklist (read before adding any set)

Authoritative per-set list: lila `COPYING.md`
(https://github.com/lichess-org/lila/blob/master/COPYING.md), read in full
2027-01-01. Lichess code itself is AGPLv3+; sets below carry their own terms.

### ✅ Allowed (free, commercial use OK with stated obligations)

| Set | Licence in lila | Obligations / notes |
|---|---|---|
| **cburnett** (Colin M.L. Burnett) | GPLv2+ *as distributed by Lichess* — **but** the originals on Wikimedia Commons are multi-licensed GFDL / CC BY-SA 3.0 / **BSD-3-Clause** / GPLv2+, "select the licence of your choice" | **Take the files from Wikimedia Commons and elect BSD-3-Clause** (keep © Colin M.L. Burnett + BSD text). Do not copy Lichess's copies and claim BSD. Sources: https://chessneat.com/pieces/cburnett/LICENSE.txt , https://www.cetanauts.org/games/chess/lib/pieces/cburnett/LICENSE.txt |
| chessnut (Alexis Luengas) | Apache-2.0 | Keep notice + licence; state changes |
| rhosgfx | CC0 1.0 | None (attribution courtesy) |
| shapes (flugsio) | CC BY-SA 4.0 | Attribute; derivatives share-alike |
| fantasy / spatial / celtic (Maurizio Monge) | MIT | Keep notice |
| kiwen-suwi, Firi | CC BY 4.0 | Attribute |
| merida, mono | GPLv2+ | Copyleft on the artwork — prefer cburnett-BSD instead |
| letter, pirouetti, pixel | AGPLv3+ | Copyleft incl. network use — avoid unless we accept AGPL for that asset |
| **Our original SVG set (planned, default)** | Ours | Default set per brief: **no cross on bishop or king**; calligraphy/shatranj-inspired set also original. Zero licence risk — the long-term answer |

### ⚠️ Non-commercial only — do NOT ship if we may ever charge

CC BY-NC-SA 4.0 sets: horsey, california, caliente, maestro, fresca,
cardinal, icpieces, gioco, tatiana, staunty, dubrovny, anarcandy, disguised,
cooke, monarchy, xkcd (CC BY-NC-SA 2.5), minimal-warmth, chessboart;
sound set **lisp** (CC BY-NC-SA 4.0). "Free site today" is not a strategy —
monetisation later would force removal. **Treat as blocklisted.**

### ⛔ Never use

| Asset | Why |
|---|---|
| **Chess.com pieces, boards, sounds, bot avatars/names, lesson/coach text, branding** | Proprietary. No exceptions, no "inspired-by" copies of artwork |
| Lichess logo/favicon | "Only use to refer to lichess.org" (lila COPYING, non-free) |
| alpha ("free for personal non-commercial"), chess7 / companion / leipzig ("freeware"), reillycraig, riohacha, Staunton (Eden Murs) | Non-free / unclear terms in lila COPYING |
| shahi-ivory-brown | Free to use but **non-derivative, non-modify** custom licence — cannot adapt; do not copy for our heritage set |
| Lichess default sounds (`public/sound`, "the other sounds") + other `public/images` artwork | Listed non-free in lila COPYING |
| Any asset found via image search without a licence page | Unknown = no |

## 3. Planned components

| Component | Licence (verified) | Obligations / decision |
|---|---|---|
| **Stockfish WASM** (analysis/review, Phase 4) | **GPLv3** engine; Stockfish.js glue MIT. https://github.com/official-stockfish/Stockfish · https://github.com/lichess-org/stockfish.wasm · https://socket.dev/npm/package/stockfish | Separate unmodified Web Worker, UCI over postMessage only (separate-program/aggregation reading; Chess.com precedent). Ship GPLv3 text + corresponding source for exact build (self-hosted mirror), keep banners, publish any engine modifications under GPLv3. Full analysis: INSPIRATION-AND-SOURCES §4. Not legal advice |
| **Lichess puzzle database** | **CC0 1.0** — any use incl. commercial, no attribution required. https://huggingface.co/datasets/Lichess/chess-puzzles/blob/main/README.md (official mirror card; origin database.lichess.org) | Ship curated subset as static shards; keep PuzzleId/GameUrl as courtesy. ~6.1M puzzles, monthly updates |
| **lichess-org/chess-openings** (ECO + opening names) | **CC0-1.0** https://github.com/lichess-org/chess-openings | Arabic opening names are our own additions |
| **Lichess game database** (if building explorer stats) | CC0 (database.lichess.org exports) | Precompute aggregates offline; never hot-depend on it |
| **Opening explorer API** (explorer.lichess.ovh) | Service, not a licence: Lichess-games explorer now requires OAuth token per request, ~20 req/min/user (reported 2026; **re-verify before any use**) https://terkea.github.io/rematch/docs/research/legal-and-business/ | **Do not build on it.** Use CC0 data instead |
| **Syzygy tablebase** | Tables: freely redistributable per generator terms (reported); probing code (shakmaty-syzygy / lila-tablebase) AGPL/GPL. Public API tablebase.lichess.ovh: no auth, CORS `*`, ≤7 pieces. https://lichess.org/@/lichess/blog/7-piece-syzygy-tablebases-are-complete/W3WeMyQA | API use: cache, one request at a time, graceful failure; exact rate limits/terms **UNVERIFIED** — check lichess.org/api + ToS before shipping. Self-hosting 3-4-5 files avoids dependency |
| **Fonts: Cairo, Tajawal, Amiri** (also Noto Naskh/Kufi Arabic, Almarai, IBM Plex Sans Arabic) | **SIL OFL 1.1** — embed/use commercially; don't sell font alone; keep OFL text with redistributed files; modified fonts keep OFL. https://openarabic.org/arabic-fonts/ · https://markyos.com/en/blog/free-arabic-fonts-commercial | Self-host woff2 subsets (privacy + speed); ship OFL.txt alongside |
| **qrcode** (table QR codes) | **MIT** https://github.com/soldair/node-qrcode | Keep notice |
| **LiveKit** (voice, Phase 3) | Server + SDKs **Apache-2.0**; LiveKit Cloud is a separate commercial service (free tier budgeted in README). https://raw.githubusercontent.com/livekit/livekit/HEAD/README.md | Keep notices; cloud use governed by their ToS/pricing, re-verify at Phase 3 |
| **Cloudflare Pages/Workers/D1** | Commercial service, free tier (README capacity math) | ToS/pricing re-verify at Phase 2 deploy |
| **Google one-tap sign-in** | Google Identity Services terms | OAuth client secret via `wrangler secret` only (architecture doc) |
| Sound sets piano/nes/sfx/futuristic (Enigmahack) | AGPLv3+ (lila COPYING) | **Avoid** — our synthesised set is original and can become a signature (wood knock / oud pluck) |
| game-icons.net icons (practice/puzzle themes in lila) | CC BY 3.0 | Attribute if ever used; prefer own icons |

## 4. Data we create

Games, ratings, chat and profiles created on Keshat are ours/users'
under our own terms (to be written in Arabic + English before launch —
privacy/retention already flagged in architecture doc). Puzzle/opening data
derived from CC0 sources stays free of obligations; our Arabic translations,
lessons, phrases and coach templates are original content.

## 5. Warnings that bite later

- **AGPL is the trap:** lila code, AGPL piece/sound sets, lila-tablebase and
  lila-openingexplorer are AGPLv3+ — using them in a network service can
  oblige offering our corresponding source to users. Default answer: **no
  AGPL components** unless Abdulrahman explicitly chooses open-sourcing.
- **NC is the slow trap:** CC BY-NC-SA assets look free today and block
  monetisation tomorrow. Blocklisted above.
- **Provenance is the licence:** same cburnett drawing = BSD-3 from Wikimedia,
  GPLv2+ from Lichess's repo. Record where every file came from, with date,
  in the commit that adds it.
- **Trademarks:** "Lichess" and "Chess.com" names/logos only for factual
  reference (e.g. credits), never implying endorsement.
- Re-verify every licence at integration time — this file is a snapshot
  (2027-01-01), not a permanent guarantee.

## 6. Credits page (ship in-app, Arabic + English)

chess.js (BSD-2) · cburnett pieces © Colin M.L. Burnett (BSD-3, via Wikimedia
Commons) · Lichess puzzle & opening data (CC0) · Stockfish (GPLv3, with source
link) when shipped · fonts (OFL) · qrcode (MIT) · LiveKit (Apache-2.0).
Honest credits are part of the brand.
