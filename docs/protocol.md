# Keshat — Table WebSocket Protocol

**Status: IMPLEMENTED (Phase 2, 2027-01-01)** in `src/worker/`
(`table-core.ts` transport-agnostic room + `table-do.ts` DO wrapper +
`index.ts` API) and `src/client/online.ts`. Deviations from the original
spec, learned in implementation: voice is **1v1 WebRTC P2P** with
`voice_signal` relay through the DO (no LiveKit token in v1 — see §5);
ready state broadcasts as `presence`; rated games require ≥2 plies;
snapshot also carries `clocks` and recent `chat`; draw re-offer cooldown
(10 plies after a decline) is enforced in the shared core.

One WebSocket connection = one seat (player or spectator) at one table.
The table is a single Durable Object; it is the **only authority** on moves,
clocks, and game state. Clients render; they never decide.

## 1. Connection & auth

```
wss://<host>/api/tables/<tableId>/ws
```

Seated/authenticated clients first `POST /api/tables/<code>/ws-ticket`
(Bearer session token, body `{seat}`) and connect with the returned
single-use, 30-second ticket: `?ticket=<ticket>&seat=<seat>&v=1`. Only the
ticket's SHA-256 hash is stored (`ws_tickets`); consumption is atomic and
bound to table+seat. Long-lived session tokens in the WS URL (`?token=`)
are rejected (`use_ws_ticket`). Cross-origin upgrades are rejected.
Also: `POST /api/logout`, `POST /api/sessions/revoke-all`,
`POST /api/reports` (moderation, rate-limited), `GET /api/games` +
`GET /api/games/<id>` (participants only).

Auth is presented at connect time, in order of preference:

1. **`Authorization: Bearer <JWT>`** — account token (Phase 2+; issued by the
   Workers API after Google one-tap sign-in, see `architecture.md`).
   Carries `sub` (user id), `name`, `exp`. Verified by the Worker before the
   upgrade is forwarded to the DO.
2. **Guest token** — `?guest=<token>` query parameter (browsers can't set
   headers on WebSocket upgrades, so guests use the query string; account
   clients may too, over `wss://` only). A guest token is an opaque,
   server-issued, per-device token obtained from `POST /api/guest`
   (Phase 2). It gives a stable guest identity (`guest:<id>`) so a player
   can reconnect to their seat and later **upgrade** the guest into an
   account without losing history.
3. **No token** — allowed only as a spectator on public tables, with a
   throwaway `anon:<random>` identity. Anon spectators cannot chat
   (anti-spam) and cannot take a seat.

Rules:

- The Worker verifies the token, then forwards the upgrade to the table's DO
  with the resolved identity in internal headers (`X-Keshat-User-Id`,
  `X-Keshat-Role-Hint`, plus name/country/rating/`avatarUrl` — see §1.1).
  The DO trusts only those headers, never anything in client messages, for
  identity.
- One identity may hold **one seat** per table. A second connection with the
  same identity replaces the first (old socket closed with code `4000`,
  reason `replaced`) — this is what makes phone→laptop handoff and
  reconnects clean.
- A seat (white/black) is bound to an identity for the whole game, including
  across disconnects. Disconnecting never forfeits instantly; see §7.

### 1.1 Identity: guest experience, cf country, unified rating, avatarUrl

> Evolution update (2027-01-02): implemented locally, **not yet published**
> to the live site. Service worker `keshat-v16`. Additive within protocol
> v1 (new optional fields; no version bump).

- **Guest creation / experience seed.** `POST /api/guest` body
  `{name?, experience?}` where `experience` is
  `'beginner' | 'intermediate' | 'advanced'`. For a brand-new guest it
  seeds the initial unified rating **100 / 600 / 1200** (Glicko-2 RD 350;
  all category rows seed at the same value). Omitted/`null` = legacy
  **1500** seed (old clients keep working); any other value ->
  `400 invalid_experience`. `POST /api/auth/google` accepts the same
  optional `experience`, but it seeds **only a brand-new Google account**:
  claiming a guest in place, or a returning user, preserves rating,
  experience and history exactly — the seed never resets an existing
  account. `PATCH /api/me` is name-only; `experience` (and `country`) in
  its body are ignored.
- **Country is automatic (cf only).** The flag country is derived
  server-side solely from Cloudflare `request.cf.country`, refreshed on
  guest create, Google auth, `GET /api/me` and `PATCH /api/me`. Any
  client-sent `country` is ignored. Only a valid ISO country code is
  stored; absent/invalid/non-country values (`XX`, `T1`) keep the
  previously stored value (never blank a known flag). There is no manual
  flag picker.
- **Unified rating payload.** The primary rating everywhere is the
  **unified overall** Glicko-2 rating, moved by every rated game at any
  time control. `GET /api/me` returns `user.rating` (rounded overall)
  plus `user.ratings = {bullet, blitz, rapid, classical, overall}`
  (categories are detail/compatibility only), `user.experience`, and
  `user.avatarUrl`. Lobby/table host and seat identities carry the
  unified rating, not the table-category rating.
- **Seat identity / `avatarUrl`.** Snapshot seats and `presence` carry
  `{id, name, country, rating, isGuest, avatarUrl}` where `rating` is the
  rounded unified overall rating and `avatarUrl` is the Google profile
  picture URL for signed-in players, `null` for guests. The Worker passes
  it to the DO via the internal `X-Keshat-User-Avatar` header (with
  `X-Keshat-User-Rating` carrying the unified rating); clients never set
  either.
- **Deploy prerequisite.** Before or with deploying this update, run the
  additive D1 migration from `db/schema.sql`:
  `ALTER TABLE users ADD COLUMN experience TEXT CHECK (experience IN
  ('beginner','intermediate','advanced'));`
  Existing rows get `NULL` (legacy), ratings untouched. If it has not run
  yet the Worker falls back to a column-less insert so account creation
  cannot break on ordering — but experience labels are then not persisted,
  so run it. (PNG icons are binary assets; a text-only publish cannot
  carry `public/icons/*.png` — publish them as files.)

## 2. Message envelope

Every message in both directions is one JSON text frame:

```json
{ "type": "move", "id": "c-17", "seq": 42, "data": { } }
```

| Field | Direction | Meaning |
|---|---|---|
| `type` | both | Message type (tables below). Unknown types → `error` `unknown_type`, connection stays open. |
| `id` | client→server | Client-chosen idempotency/ack id (any string ≤ 64 chars). The server echoes it in the resulting event or `error`, so the client can match responses and safely retry. Required on `move`; optional elsewhere. |
| `seq` | server→client | Per-table, monotonically increasing sequence number assigned by the DO to **every** broadcast event (starting at 1). Absent on direct replies that aren't table events (`pong`, `error`, `voice_token`). See §6. |
| `data` | both | Type-specific payload object. |

Limits: max frame 16 KiB; `chat` text ≤ 500 chars; all strings are treated
as untrusted and escaped by renderers. Binary frames are rejected
(`error` `bad_frame`) — voice media never travels over this socket
(WebRTC P2P; only signaling is relayed, §3).

## 3. Client → server

| Type | `data` | Notes |
|---|---|---|
| `create_table` | `{ timeControl, rated, visibility, seat: "white"\|"black"\|"random" }` | Sent on the lobby socket (`/api/lobby/ws`, Phase 2) or via `POST /api/tables`; creates the DO and returns `table_created { tableId, joinCode }`. Listed here because it's part of the table lifecycle; on a table socket it is an error. `timeControl`: `{ initialMs, incrementMs }` from an allow-list of presets (bullet/blitz/rapid/classical + casual untimed). |
| `join_table` | `{ seat?: "white"\|"black"\|"spectator", lastSeenSeq?: number }` | First message after connect (or implied by connect + query params). Requests a seat; if taken/full you become a spectator and the `snapshot` says so. `lastSeenSeq` triggers resync (§6). |
| `ready` | `{}` | Seated player is ready; game starts when both seats are filled **and** both ready (or auto-ready on join for link-invite tables — table setting). |
| `move` | `{ from, to, promotion? }` **or** `{ san }` | UCI-style squares (`"e2"→"e4"`, `promotion: "q"\|"r"\|"b"\|"n"`). `id` **required**. Server validates legality, turn, and clock. Illegal/out-of-turn → `error`, no state change. Duplicate `id` → original result re-sent, move not applied twice. |
| `resign` | `{}` | Seated player resigns. Irreversible; ends the game. |
| `draw_offer` | `{}` | Offers a draw. Only on your turn or immediately after your move (standard etiquette; enforced). One outstanding offer per player; re-offering within 10 plies of a decline → `error` `draw_cooldown`. |
| `draw_accept` / `draw_decline` | `{}` | Responds to opponent's outstanding offer. Making a move also implicitly declines. |
| `takeback_offer` | `{}` | تراجع — asks the opponent to allow undoing your last move (mistake fix). Active game only, you must have moved at least once, max 3 requests per player per game, 30 s cooldown after a decline. See §4.1. |
| `takeback_accept` / `takeback_decline` | `{}` | Responds to the opponent's outstanding takeback request. The requester sending `takeback_decline` withdraws their own request (no cooldown). Any move by either side cancels a pending request; unanswered requests expire after 30 s. |
| `claim_abandon` | `{}` | Claims a win when the opponent has been disconnected past the grace period (§7). Server verifies disconnect duration; premature claims → `error`. |
| `rematch` | `{}` | After `game_over`, requests a rematch (colours swap). Both players must send it within 60 s; then a new game starts at the same table with a fresh `gameId` and continuing `seq`. |
| `chat` | `{ text }` | Table chat. Seated players + spectators with an account/guest identity; anon spectators cannot. Guests included — chat is never gated behind sign-in. Rate-limited (§8). |
| `voice_signal` | `{ kind: 'offer'\|'answer'\|'ice'\|'bye'\|'mute', payload }` | 1v1 WebRTC signaling relay: seated players only (guests speak too — voice never gated), relayed only to the other seat, payload ≤8KiB, rate-limited. Media is P2P (free STUN); symmetric NAT may fail — TURN/LiveKit is the later scale path. Spectator voice (listen-only) later. |
| `ping` | `{ t }` | Client timestamp (ms). Server replies `pong { t, serverTime }`. At most every 30 s — this is for latency display and dead-connection detection, not clock sync (§7). |
| `reconnect` | `{ lastSeenSeq }` | Sent right after re-joining (may be folded into `join_table`). Requests replay of events after `lastSeenSeq`, or a fresh `snapshot` if the gap is too large (§6). |

## 4. Server → client

Broadcast events carry `seq`; direct replies don't.

| Type | `data` | Notes |
|---|---|---|
| `snapshot` | `{ table, game, you, seq }` | Full authoritative state: table settings + lifecycle state, seats & identities, spectators count, current FEN, move list (SAN), clocks `{ whiteMs, blackMs, turn, lastMoveAtServerTime }`, draw-offer and takeback-request state (§4.1), `you: { identity, seat }`, and the current `seq`. Sent on join and whenever resync-by-replay isn't possible. Client must discard local state and render this. |
| `presence` | `{ identity, seat, connected, name?, rating? }` | Someone joined/left/disconnected/reconnected/took a seat. |
| `game_started` | `{ gameId, white, black, timeControl, rated, category }` | Both ready; clocks start on White's first move (or immediately, per time-control preset — decided per preset, stated in `snapshot`). |
| `move_applied` | `{ gameId, ply, san, fen, by, clocks, drawOffer? , clientMoveId? }` | A move was validated and applied. `clocks` is the authoritative remaining time for both sides **after** increment, plus `serverTime`. This is also the ack for the mover (matched by `clientMoveId`). |
| `clock_sync` | `{ clocks, serverTime }` | Sent on `game_started`, on reconnect/snapshot, and when a flag-fall is being adjudicated. **Not** sent per second — clients interpolate between syncs (§7). |
| `draw_offered` / `draw_declined` | `{ by }` | Draw negotiation state changes. (Acceptance → `game_over`.) |
| `takeback_offered` | `{ by, byId, expiresAtMs, requestsUsed, table, game, clocks, serverTime }` | A takeback was requested (`by` = colour, `byId` = user id). Broadcast to everyone; doubles as the requester's ack. The opponent's client shows «هل تسمح له يرجع النقلة؟» until `expiresAtMs`. |
| `takeback_accepted` | `{ by, byId, acceptedBy, rewoundPlies, fen, turn, moveCount, table, game, clocks, serverTime }` | Request granted; the game rewound to before the requester's last move. `game`/`clocks` are the full authoritative snapshot — clients discard local state and render it, exactly like `snapshot`. |
| `takeback_declined` | `{ by, offeredBy, offeredById, reason: "declined"\|"withdrawn", table, game, clocks, serverTime }` | Request refused (`by` = decliner) or withdrawn by the requester. A decline starts the requester's 30 s re-request cooldown. |
| `takeback_expired` | `{ by, offeredBy, table, game, clocks, serverTime }` | Request lapsed unanswered after 30 s (DO alarm, or lazily on the next message/connect). No cooldown. A move cancelling a request instead flags `takebackCancelled: true, takebackOfferBy` on that `move_applied`. |
| `game_over` | `{ gameId, result: "1-0"\|"0-1"\|"1/2-1/2", reason, pgn, ratings? }` | `reason`: `checkmate`, `resignation`, `timeout`, `stalemate`, `insufficient_material`, `fifty_move`, `threefold_repetition`, `draw_agreed`, `abandoned`, `abort`. `ratings` (rated games): primary `{ white: { before, after }, black: { before, after } }` is the **unified overall** rating (§1.1), repeated under `ratings.overall`, with per-category detail under `ratings.category` (compatibility/detail only — display the primary). Sent once the D1 update completes; may arrive in a follow-up `ratings_updated` if D1 is slow — clients must handle either. Seat ratings update to the new unified values immediately, so a rematch shows fresh numbers. |
| `chat` | `{ from, seat, text, serverTime }` | A chat message. Server stamps identity; client-supplied names are ignored. |
| `voice_signal` | `{ from, kind, payload }` | Relayed WebRTC signaling from the other seated player. |
| `pong` | `{ t, serverTime }` | Direct reply to `ping`. |
| `error` | `{ code, message, refId? }` | Direct reply. `refId` echoes the client `id` that failed. Connection stays open unless stated in §5. |

### 4.1 Takeback (تراجع) rules

Consent-based undo for mistakes — identical in rated and casual games
(consent *is* the safeguard; there is no unilateral undo):

- **Request** (`takeback_offer`): active game only, requester must have
  made ≥1 move, one request outstanding at a time, **max 3 requests per
  player per game** (every request counts, however it ends), and a
  **30 s cooldown** after your request is declined before you may ask
  again (`error` `takeback_cooldown` carries `retryAfterMs`).
- **Accept** (`takeback_accept` by the opponent): rewinds to just before
  the requester's last move — **1 ply** if the opponent hasn't replied
  yet, a **full round (2 plies)** if they have. It is the requester's
  turn again. **Both clocks are restored** to the snapshot from the start
  of that turn (each side's remaining time after their last surviving
  move), and the requester's clock restarts at acceptance: thinking time
  on the rewound move(s) is refunded to both sides, negotiation time is
  charged to nobody. Any outstanding draw offer lapses.
- **Decline / withdraw / expiry / cancel**: decline starts the cooldown;
  withdraw (requester sends `takeback_decline`), 30 s expiry, and
  cancellation by any move do not. On decline/expiry/cancel the clocks
  simply kept running as usual.
- A flag that falls while negotiating stands — accepting after the
  side-to-move flagged ends the game on time instead of rewinding.
- Pending state is in the authoritative snapshot (`game.takebackOfferBy`,
  `game.takebackOfferedAtMs`, `game.takebackRequests`,
  `game.takebackLastDeclinedAtMs`, plus `table.takebackOfferBy`), so a
  reconnecting client re-renders the prompt from `snapshot` alone.

## 5. Error codes

| Code | Meaning | Connection |
|---|---|---|
| `bad_frame` | Not JSON / binary / oversized frame | stays open; 3 in a row → close `4002` |
| `unknown_type` | Unrecognised `type` | stays open |
| `unauthorized` | Missing/invalid token for a seat or chat | close `4001` if at join; else stays open |
| `table_full` | Both seats taken (you're spectating instead — informational, with `snapshot`) | stays open |
| `not_seated` | `move`/`resign`/`ready`/… from a spectator | stays open |
| `not_your_turn` | Move by the side not to move | stays open |
| `illegal_move` | Move not legal in current position | stays open |
| `game_not_started` / `game_over_already` | Action outside a live game | stays open |
| `draw_cooldown` | Draw re-offer too soon after decline | stays open |
| `no_takeback_offer` / `takeback_already_offered` / `cannot_accept_own_takeback_offer` | Takeback negotiation state mismatch (nothing pending / one already pending / accepting your own) | stays open |
| `takeback_no_moves` | Requester has not made a move yet | stays open |
| `takeback_limit_reached` | 3 takeback requests already used this game | stays open |
| `takeback_cooldown` | Re-request within 30 s of a decline; `data.retryAfterMs` included | stays open |
| `rate_limited` | Too many messages (§8); `data.retryAfterMs` included | stays open; sustained abuse → close `4003` |
| `voice_unavailable` | Phase 3: voice off for this table / monthly budget exhausted | stays open |
| `replaced` | Same identity connected elsewhere | close `4000` |
| `server_error` | Unexpected DO failure; client should reconnect + resync | close `1011` |

Error `message` is a developer-facing English string; clients localise by
`code` (Arabic first). Never render `message` raw to players.

## 6. Sequence numbers, reconnect & resync

- The DO assigns `seq` to every broadcast event, strictly +1, persisted in DO
  storage with a bounded replay log (last **200 events** per table).
- Clients track `lastSeenSeq` = highest `seq` applied, and send it in
  `join_table`/`reconnect` after any reconnect.
- If `lastSeenSeq` is within the replay log, the DO replays exactly the
  missed events (original `seq`s), then a `clock_sync`. No snapshot needed.
- If it's older than the log (or absent/0), the DO sends a full `snapshot`
  (with current `seq`); the client replaces all local state.
- Clients must apply events in `seq` order and ignore `seq ≤ lastSeenSeq`
  (duplicates happen at reconnect boundaries). A gap (`seq > lastSeenSeq + 1`
  outside replay) means: request resync via `reconnect`.
- Moves are idempotent by client `id` (§3), so a client that sent a move,
  lost the socket before the ack, and reconnects can re-send the same `id`
  safely: it gets the original `move_applied` (or the original `error`)
  back, never a double move.

## 7. Clocks — server-authoritative

- The DO's clock is the only clock. It records `lastMoveAtServerTime` and
  each side's remaining ms; remaining time for the side to move is computed
  as `storedMs − (now − lastMoveAt)`, increment added on move completion.
- Clients render a ticking clock by interpolating from the last
  `move_applied`/`clock_sync` (`clocks` + `serverTime`, corrected by the
  ping-measured offset). Display only — a client clock showing 0.0 means
  nothing until the server says `game_over` (`timeout`).
- Flag-fall is adjudicated by the DO (alarm scheduled at the moment the
  side to move would flag), applying standard rules: timeout vs.
  insufficient mating material = draw, etc. (chess.js for position checks).
- **Disconnects don't pause the clock** (rated games). In casual games the
  table setting `pauseOnDisconnect` may freeze clocks for up to 60 s per
  disconnect. A player disconnected for the whole grace period
  (default 60 s, casual; clock-based, rated) loses by `abandoned` if the
  opponent claims it (`claim_abandon` — Phase 2 detail, same envelope).
- Latency compensation: none beyond using server receive-time for moves.
  This is a social majlis, not a bullet arena; if bullet ever matters,
  revisit with measured data.

## 8. Anti-cheat & abuse basics

- **Server validates everything**: legality (chess.js on the DO), turn,
  seat ownership, game phase, draw-offer rules, time control. A modified
  client can at worst send illegal moves and get errors.
- **No engine assistance detection in Phase 2** — honest scope. Phase 4 adds
  statistical review (move-time/accuracy outliers) + reports; until then,
  rated play is friends/majlis-scale and the report button is the tool.
  We will not claim anti-cheat we don't have.
- **Rate limits** (per identity, enforced in the DO): chat 5 msgs / 10 s,
  moves effectively bounded by turn order + 10/s hard cap, `ping` 1/5 s,
  join attempts 10/min per IP at the Worker. Violations → `rate_limited`.
- Chat is plain text, length-capped, no links rendering for guests,
  block/report from day one of accounts (schema has `reports`).
- Spectators see the same position as players (no hidden-info variant), so
  spectating leaks nothing. If a "no spectators" table setting exists,
  it's enforced at join, not by hiding data after sending it.

## 9. Table lifecycle

```
            create_table
                 │
                 ▼
            ┌─────────┐  both seats filled + both ready   ┌─────────┐
            │ WAITING │ ─────────────────────────────────▶ │ PLAYING │
            └────┬────┘                                    └────┬────┘
                 │ creator leaves & table empty                 │ mate / resign /
                 │ (or 30 min idle)                             │ timeout / draw …
                 ▼                                              ▼
            ┌─────────┐   both rematch (≤60 s, colours swap) ┌─────────┐
            │ CLOSED  │ ◀─────────────────────────────────── │ FINISHED│
            └─────────┘   rematch window expires / both leave└────┬────┘
                 ▲                                              │
                 └────────────── new game (PLAYING) ◀───────────┘
```

- `WAITING` — seats open; join code/link valid; chat + presence live.
- `PLAYING` — a game is live; seats locked to identities; spectators may
  join/leave freely (public tables).
- `FINISHED` — result recorded to D1, rematch window open (60 s), chat
  continues. Rematch creates a new `gameId` at the same table.
- `CLOSED` — DO state archived/cleaned; join code dead. Idle tables
  (WAITING 30 min, FINISHED past rematch window with nobody connected)
  close themselves via DO alarm. Finished games persist in D1 regardless.

## 10. Versioning

Envelope and types above are **protocol v1**. Additive changes (new types,
new optional fields) don't bump the version; breaking changes do, and the
client sends its version as `?v=1` at connect. The DO rejects versions it
doesn't speak with close code `4004` and a plain-language reason.
