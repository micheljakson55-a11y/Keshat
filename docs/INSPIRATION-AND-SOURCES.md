# Inspiration & Sources — كشات (Keshat)

**Brief (Abdulrahman, 2027-01-01):** use every perfect source, be influenced by
other chess sites to grow this one, surprise me — a dream site for every Arab
chess lover. **Constraints:** zero spend / free-licensed only, never Chess.com
art, honest placeholders (nothing presented as working that isn't).

**How to read this doc.** Features are *ideas* — ideas aren't copyrightable,
so we may learn from Lichess/Chess.com freely. Assets, code, text, sounds and
data are different: each row names the free source we'd actually build from and
its verified licence. Licence detail and obligations live in
[`LICENSES.md`](LICENSES.md). Verified 2027-01-01 from the sources cited;
anything not verified is labelled **UNVERIFIED** — do not ship on it.

**Phases** match the README roadmap: **2** backend/tables/accounts, **3**
voice+spectating, **4** polish/tournaments, **4+** later (only with real usage).

---

## 1. Learn from Lichess (free, open-source — AGPLv3 code we do *not* copy)

Lichess's own feature list confirms: arena + Swiss tournaments, simuls,
Stockfish analysis board, studies, insights, opening explorer, 7-piece
tablebase, PGN import/export, TV/teams/friends/challenges, custom
boards/pieces/themes — all free
([lichess.org/features](https://lichess.org/features)).
Its code (lila) is AGPLv3+
([COPYING.md](https://github.com/lichess-org/lila/blob/master/COPYING.md)) —
we take *inspiration and data*, never lila code, unless we one day choose AGPL.

| Feature | Source site | Free source to build it | Licence (verified) | Phase | Growth / value | Notes |
|---|---|---|---|---|---|---|
| Premoves | Lichess | Own code on chess.js move gen | chess.js BSD-2-Clause ([github](https://github.com/jhlywa/chess.js/)) | 2 | Essential for blitz/bullet feel; players expect it | Queue one premove, validate on opponent's move, cancel on illegal; server still authoritative |
| Analysis board (eval bar, best lines, arrows) | Lichess | Stockfish WASM in a separate Web Worker, UCI over postMessage | Stockfish GPLv3 — see §4 analysis ([official-stockfish](https://github.com/official-stockfish/Stockfish)) | 4 | The #1 "serious chess site" signal; retention after games | Lazy-load engine only on analysis page (multi-MB); never during live rated games |
| Puzzles (rated, themed) | Lichess | Lichess puzzle DB, curated subset shipped as static JSON shards | **CC0 1.0** ([database.lichess.org](https://huggingface.co/datasets/Lichess/chess-puzzles/blob/main/README.md) mirror card; ~6.1M puzzles) | 4 (daily puzzle earlier, see §3) | Solo loop when no opponent online; daily habit | Filter by rating/themes; Arabic theme names are our own translation (puzzleTheme.xml is CC0 per lila COPYING) |
| Puzzle Streak / Storm / Racer | Lichess | Same CC0 puzzle DB + own timers; Racer = our table DOs | CC0 data; own code | 4+ | Addictive, shareable scores; Racer fits majlis tables perfectly | Storm = 3-min sprint w/ combo bonus; Streak = harder until one mistake; Racer = race friends at a table |
| Opening explorer (names/ECO) | Lichess | lichess-org/chess-openings TSV (a–e.tsv) | **CC0-1.0** ([github](https://github.com/lichess-org/chess-openings)) | 4 | Opening name shown live in Arabic = instant delight + learning | ~3,800 lines; we add Arabic names for famous openings ourselves |
| Opening explorer (win-rate stats) | Lichess | Build our own aggregates from CC0 Lichess game DB, **or** nothing | Games DB CC0 (database.lichess.org); explorer API now needs OAuth + ~20 req/min/user — **not** viable as our backend (see LICENSES) | 4+ | Nice, not core | Don't depend on explorer.lichess.ovh per-user; precompute a small static stats file if ever |
| Studies (chapters, annotations, collab) | Lichess | Own code: PGN chapters in D1 + board; share by link | Own code; chess.js BSD-2 | 4+ | Coaches/creators bring audiences | Start as "مجلس الدراسة": one shared board, host moves, guests watch + voice — fits our table model |
| Arena tournaments (continuous pairing, streaks, berserk) | Lichess | Own pairing on table DOs + D1 standings | Own code | 4 | Event nights = growth spikes; Ramadan arena (see §6) | Berserk (half clock, +1) is a beloved mechanic; streak bonus keeps people playing |
| Swiss tournaments | Lichess | Own pairing (score groups) | Own code | 4+ | Clubs/schools need Swiss | After arena; more scheduling complexity |
| Simul (one host vs many boards) | Lichess | One host identity seated at N table DOs | Own code | 4+ | Streamer/strong-player events; spectators kibitz | Cap boards by free-tier budget; host clock shared |
| TV / Watch (best live games, channels) | Lichess | Lobby query over public tables (highest rated / most spectators) | Own code | 3 | Spectating is social proof; empty-site killer | "مجلس المشاهدة": auto-feature the liveliest table; honest counts only |
| Keyboard moves (type SAN/UCI) | Lichess | Own input parser on chess.js | BSD-2 (chess.js) | 2 | Accessibility + speed; blindfold enabler | Arabic piece letters too (e.g. حصان = N) — a first |
| Zen mode (hide ratings/names, `z`) | Lichess | Own CSS toggle | Own code | 2 | Calm play; cheap to build | Hide everything but board+clocks |
| Themes (board/piece/background) | Lichess | Own CSS boards; piece sets from LICENSES allowlist only | Per-set (see LICENSES) | 2–4 | Personalisation, screenshots | Default set: **no cross on bishop/king** (Abdulrahman's brief) — original SVG set planned |
| Sound sets | Lichess | Own WebAudio oscillators (already in `src/client/sound.ts`); optionally Enigmahack sets | Ours: original. Lichess piano/nes/sfx/futuristic: AGPLv3+ ([COPYING](https://github.com/lichess-org/lila/blob/master/COPYING.md)) — avoid unless AGPL accepted | 2 | Feel/polish | **Never** Lichess default `public/sound` (non-free) or Chess.com sounds. Synthesised oud/wood-knock set = signature |
| Coordinates (inside/outside/none) | Lichess | Own rendering | Own code | 1–2 | Learning + accessibility | Arabic-Indic numerals option (١٢٣) beside a–h |
| Blindfold mode | Lichess | Own toggle hiding pieces + keyboard/click squares | Own code | 4 | Novelty, training, stream content | Pair with Arabic move announcements |
| Coordinates trainer | Lichess | Own timed drill | Own code | 4 | Solo micro-habit, leaderboard | 30-second drill, shareable score |
| Learn / Practice lessons | Lichess | Own Arabic lessons (positions are facts; text ours) | Own content | 4+ | Beginners are the biggest Arab audience | Start with 10 Arabic micro-lessons, not a curriculum clone |
| Insights (your openings, phases, accuracy) | Lichess + Chess.com | Own aggregation over D1 games; accuracy via Stockfish WASM locally | Own code; GPLv3 engine rules §4 | 4+ | "Why do I lose?" = retention | Compute on-device from stored PGNs; no server engine cost |
| Endgame tablebase (≤7 pieces) | Lichess | tablebase.lichess.ovh public API, or Syzygy 3-4-5 files self-hosted | API: no auth, CORS `*`; server code AGPL, tables freely redistributable per generator terms — rate/terms **partly UNVERIFIED**, see LICENSES | 4 | Perfect endgame answers in analysis | Cache aggressively; one request at a time; degrade gracefully offline |

## 2. Learn from Chess.com (commercial — ideas only, zero assets)

Chess.com's model: play free, training rationed (free ≈ 3 puzzles/day,
1 game review/day, 20+ bots; lessons/insights/coach explanations paywalled)
— summarised from its published plan limits
([comparison](https://www.chessmess.online/compare),
[plan breakdown](https://chesscheckmate.com/learn/chess-com-premium-vs-free.html)).
**Our wedge: everything they ration, we give free in Arabic** — unlimited
puzzles (CC0), unlimited local analysis (Stockfish WASM on the player's
device, $0 server cost), Arabic coach phrases. Never copy their art, sounds,
bot names/avatars, lesson text, or "Brilliant!!" trade dress.

| Feature | Source site | Free source to build it | Licence | Phase | Growth / value | Notes |
|---|---|---|---|---|---|---|
| Lessons (interactive, path) | Chess.com | Own Arabic content + board exercises | Own content | 4+ | Beginner funnel + SEO | Short, dialect-friendly, voice-over optional later |
| Bot personalities | Chess.com | Own engine (existing built-in opponent) with named Arabic personas + strength/style knobs (aggression, blunder rate, opening book from CC0 data) | Own code/data | 2–4 | Playable at 3am; characters are shareable | e.g. «العم أبو فهد» (solid), «سالم المتهوّر» (sacrifices). No real-person likeness without consent |
| Leagues (weekly divisions, promotion) | Chess.com | Own D1 weekly points (games/puzzles) | Own code | 4 | Weekly return loop; Chess.com credited leagues with +20% live games ([their update](https://www.chess.com/article/view/chesscom-update-5-million-new-members)) | Majlis leagues by country/dialect (§6); honest, no dark patterns |
| Clubs | Chess.com | Own groups on D1: members, club tables, club arena | Own code | 4 | Community gravity; clubs recruit for us | Start as "مجالس" (named rooms) before full clubs |
| Game Review / Coach (move labels, explanations) | Chess.com | Stockfish WASM evals + our Arabic explanation templates from eval swings/tactics detection | GPLv3 engine §4; templates ours | 4 | The feature players pay Chess.com for — free here | Labels in Arabic (رائعة! / خطأ فادح); explain *why* in plain dialect; run locally, unlimited |
| Daily puzzle | Chess.com + Lichess | One CC0 puzzle/day, same for everyone, streak counter | CC0 | 2–3 | Daily habit + WhatsApp share ("حلّيت لغز اليوم؟") | Deterministic by date; no server cost; works offline once cached |
| Streaks (daily activity) | Chess.com | Own counters (puzzle/game/lesson) | Own code | 3 | Retention | Forgiving streaks (freeze days) — kindness as brand |
| Shareable cards (game/stats image) | Chess.com | Own canvas/SVG render → PNG; Web Share API | Own code; fonts OFL | 3 | Every shared win is an ad in WhatsApp/X | Arabic card, board + result + table QR; no fake stats |
| Insights / Stats | Chess.com | Own D1 aggregation (see §1) | Own code | 4+ | Retention | Free here vs Diamond there — say so plainly |
| Friends & challenges | Both | Own friend graph + challenge links | Own code | 2–3 | Invite loop (§5) | Challenge = table link with preset time control |
| Classroom (coach + students, voice) | Chess.com | Our study table + LiveKit voice | LiveKit Apache-2.0 SDKs | 4+ | Coaches bring classes | One host board, students kibitz — natural majlis |

## 3. Social & growth features (our home turf — neither incumbent does Arabic social)

| Feature | Source | Free source | Licence | Phase | Growth / value | Notes |
|---|---|---|---|---|---|---|
| WhatsApp invite + QR table links | Ours (pattern: link-join games) | `qrcode` npm (browser build) + `wa.me` share intent / Web Share API | qrcode **MIT** ([github](https://github.com/soldair/node-qrcode)) | 2 | **The** growth loop: table link in a WhatsApp group = 4 friends seated in 10s | Guest straight into table, no signup wall (§5); QR for in-person majlis/café |
| Spectator kibitz voice | Ours | LiveKit room per table, spectators listen + optional talk | Apache-2.0 SDKs; Cloud free tier already budgeted | 3 | Watching friends + banter is the majlis | Voice caps per README math; text kibitz always free |
| Dialect quick phrases / reactions | Ours | Own phrase packs (Saudi/Egyptian/Levantine/Maghrebi/Gulf) + emoji-free reaction chips | Own content | 2–3 | Instant identity; zero typing on phone | «كش ملك يا وحش!», «العب بسرعة يا بطل» — respectful, moderated list |
| Majlis rooms by country/dialect | Ours | Named public tables/rooms in D1 directory | Own code | 3 | Belonging; dialect voice rooms nobody else offers | 🇸🇦 مجلس السعودية etc.; flags: use emoji or MIT flag set — verify before shipping images |
| Ramadan-night tournaments | Ours | Arena engine (§1) scheduled post-iftar/taraweeh | Own code | 4 | Seasonal spike; sponsors later | «بطولة ليالي رمضان» nightly arena, leaderboard across the month |
| Streamer tables | Ours + Lichess TV idea | Public table + spectator mode + share link; embed later | Own code | 3–4 | Creators bring audiences | Delay option to prevent stream-sniping in rated games |
| Share game image / PGN / GIF | Chess.com pattern | Own canvas render; PGN from chess.js | Own/BSD-2 | 3 | Viral loop | PGN copy button + image card + replay link |
| Rematch streaks (best-of series) | Ours | Series score on table DO («الثأر» mode) | Own code | 2 | Sessions get longer; rivalries form | First-to-5 with running score banner |
| Friends / challenges / presence | Both | D1 friend graph; presence via DO/lobby | Own code | 3 | Return visits | "صديقك متصل الآن" only with consent |
| SEO Arabic landing pages | Ours | Static Pages: /العب-شطرنج, /لغز-اليوم, /تعلم-الشطرنج … | Own content | 2 | Free acquisition forever (§5) | Real playable board above the fold, not blog spam |
| PWA install prompt timing | Ours | `beforeinstallprompt` deferred until after first finished game | Platform API | 2 | Installed = retained | Never on first load; Arabic prompt with honest benefit |
| Notifications (turn / friend online / tournament) | Both | Web Push (VAPID) via Worker; opt-in per category | Platform API | 3–4 | Bring-back loop | Permission honesty (§5): ask after value, explain, easy off, no spam |

## 4. The Stockfish question (GPLv3) — can a closed web app load it?

**Verified:** Stockfish is GPLv3; distributing it (serving the .js/.wasm to
browsers *is* distribution) requires shipping the licence + corresponding
source (or a pointer to it) for the exact binary, and any modifications stay
GPLv3 ([official repo terms](https://github.com/official-stockfish/Stockfish)).
The npm `stockfish` package (Stockfish.js, by Chess.com's Nathan Rugg) is
GPLv3 for the engine, MIT for glue
([socket.dev summary](https://socket.dev/npm/package/stockfish));
lichess-org/stockfish.wasm / stockfish-web are likewise GPLv3
([github](https://github.com/lichess-org/stockfish.wasm)).

**Must our whole app become open-source?** The widely-followed reading —
backed by the FSF's own criterion — is **no, if the engine stays a separate
program**: pipes/sockets/command-line style communication "normally" means
separate programs; shared address space / intimate internal structures means
one program (GNU GPL FAQ, summarised at
[safeguard.sh](https://safeguard.sh/resources/blog/gpl-mere-aggregation-shipping-gpl-with-proprietary-software)).
A Web Worker talking UCI text over `postMessage` is the browser equivalent of
a pipe between separate programs. Precedent: Chess.com itself runs GPLv3
Stockfish.js inside its closed-source web app. **This is engineering
research, not legal advice**; the boundary is ultimately a legal question.

**Our compliance recipe (if/when we ship Stockfish, Phase 4):**
1. Engine as separate, unmodified worker files — never bundled into our JS,
   never linked into our WASM, UCI strings only.
2. Ship GPLv3 text + an in-app "المحرك: Stockfish (GPLv3) — المصدر" link;
   self-host/mirror the exact corresponding source (version-pinned) rather
   than pointing at a moving upstream.
3. Keep copyright/licence banners intact; no DRM/anti-tamper on engine files.
4. Any engine modification → publish it under GPLv3.
5. Prefer the single-threaded "lite" build: no COOP/COEP cross-origin
   isolation headers needed, smaller download (verify size at integration).

**Alternatives, honestly:** (a) our own engine (current built-in opponent) —
full control, far weaker, fine for bots/personalities; (b) server-side
Stockfish — GPL still applies to distribution, plus server cost we don't
have; (c) no engine until Phase 4 — analysis is not the launch product,
the majlis is. **Recommendation:** bots = our engine now; Stockfish WASM
worker for analysis/review in Phase 4 under the recipe above.

## 5. Growth architecture

**Invite loop (the core):** Create table → link/QR/WhatsApp share → friend
taps → **guest seated immediately** (display name only, pre-filled suggestion,
no email/password/Google wall) → plays → *after* the game: "احفظ تقييمك"
Google one-tap (already decided) + rematch + invite another friend. Every
step before first move is a leak; the table link must land *in the chair*,
spectating if the game already started. Measure: link→seated conversion,
seated→first-move, games per invite.

**SEO Arabic landing plan.** Static, fast, Arabic-first pages each with a
playable board/puzzle above the fold and honest copy. Example search intents
(validate volumes before building many — **UNVERIFIED** demand):
«لعب شطرنج اون لاين», «شطرنج مع صديق», «لعب الشطرنج ضد الكمبيوتر»,
«لغز شطرنج اليوم», «تعلم الشطرنج للمبتدئين», «افتتاحيات الشطرنج»,
«شطرنج بدون تسجيل», «بطولات شطرنج اون لاين». One page per intent, internal
links to tables/daily puzzle, Arabic meta + OG cards (shareable-card renderer
reused), sitemap, no keyword stuffing, no fake online counts.

**Install prompt:** capture `beforeinstallprompt`, show our own Arabic prompt
only after the first *finished* game (or 3rd visit), once, dismissible
forever. Benefit stated honestly: «أيقونة على شاشتك، ولعب بدون متصفح».

**Notifications plan (permission honesty):** never ask on load. Ask in-context:
after a challenge is sent ("نعلمك إذا قبل؟"), after joining a tournament,
after adding a friend. Categories separate (your turn in daily game / friend
online / tournament starting), each opt-in, quiet hours respected, one-tap
off in settings, no marketing blasts. iOS requires installed PWA for Web
Push — say so plainly instead of pretending.

**Anti-spam / trust:** rate-limit invites, report/block from day one
(architecture doc), no fake players/counts/ratings ever, dialect phrases from
a curated list, voice rooms opt-in with mute/report.

## 6. Surprise shortlist — 5 dream features for Arab chess lovers

1. **Dialect voice majlis by country** — «مجلس الرياض», «مجلس القاهرة»,
   «مجلس الشام»: persistent voice tables where the banter *is* the product.
   Feasibility: **high** — LiveKit rooms + room directory (Phase 3); voice
   budget caps are the constraint, text kibitz unlimited.
2. **Ramadan Nights Arena** — nightly post-taraweeh arena through Ramadan,
   month-long leaderboard, «بطل ليالي رمضان» title. Feasibility: **high**
   once arena exists (Phase 4); scheduling + Arabic event page only.
3. **Arabic coach voice phrases** — game review explained in warm dialect
   templates («هنا ضيّعت الحصان يا بطل، كان الأفضل…») generated from Stockfish
   evals, optionally spoken via device TTS. Feasibility: **medium** —
   templates + tactic detection are ours to write; no paid AI needed.
4. **Calligraphy piece set** — original SVG pieces inspired by Arabic
   calligraphy / shatranj heritage, default set with **no cross on bishop or
   king** per brief, plus a heritage shatranj-style set. Feasibility:
   **medium** — design effort, zero licence risk (original art, ours).
   Note: lichess's shahi set is non-derivative-licensed — do **not** copy it.
5. **Majlis leagues & rivalries** — weekly country/dialect leagues, friend
   head-to-head records («أنت ٧ – ٥ ضد سالم»), best-of «الثأر» series,
   shareable rivalry cards. Feasibility: **high** — D1 aggregation over games
   we already store (Phase 4).

*Runners-up:* coordinates trainer in Arabic numerals, blindfold with Arabic
move announcements, puzzle racer at a majlis table, simul nights with Arab
titled players, opening explorer with Arabic opening names («دفاع الملك الهندي»).

## 7. What we deliberately will NOT do

- No Chess.com art/sounds/names, no Lichess logo, no non-free piece/sound sets
  (full list in LICENSES.md), no copying lesson/coach text.
- No paywalling puzzles/analysis — free is the brand and the wedge.
- No fake online counts, fake ratings, bot-filled "players", or unwired
  features shown as working (project rule: honest placeholders).
- No dependence on Lichess APIs as our backend (rate limits/auth/revocation);
  CC0 datasets yes, live API dependency no.

## Competitor: PlayShatranj (playshatranj.com) — found 2027-01-01

Closest direct competitor to our social-chess idea: social chess with
built-in HD video/voice chat, synced music, Stockfish analysis, puzzles,
rated play, tournaments, and clubs. Study its features/positioning only —
do not copy assets, text, or branding.

What it validates: voice/video at the table is a real differentiator people
build whole products around; analysis + puzzles + rated + tournaments +
clubs is the expected feature floor for a serious chess site.

Where we can win (our wedge): Arabic-first RTL experience (not a translated
afterthought), majlis tables with dialect voice rooms by country, cross-free
original piece sets, Google one-tap + guest-straight-into-the-chair invite
links (WhatsApp-first), free-tier economics, and honest no-paywall puzzles
(CC0 database) instead of rationed features.

### Naming note (decided 2027-01-01: كشات / Keshat)

Abdulrahman chose **كشات / Keshat** — كش (check) + كشتة (gathering with
friends). The majlis soul stays in the product (majlis tables, default
Majlis piece set/board style); only the product name changed from the
working name شطرنج المجلس / Majlis Chess. Rejected: **"ArbChess"** (an
Arbitrum memecoin with arbchess.com taken), plain **"Shatranj"**
(playshatranj.com, a Persian chess app, and the ancient variant itself —
too generic to own), and **كش مات** (existing Arabic chess-learning site,
Kishmat). A search for كشات found no exact chess brand — that is not a
legal clearance; check trademarks/domains before public launch. Branding
lives in one place — `src/client/brand.ts` — with static copies in
`index.html` and `public/manifest.webmanifest` kept in sync.
