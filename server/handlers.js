// server/handlers.js — socket.io event wiring.
//
// Step 7a (this file): timer preference layer only.
//   - Per-connection in-memory Map: socket.id -> seconds|null (RULES.UNLIMITED).
//     Stored only; NEVER applied to a running game. The server reads it when a
//     player's NEXT game starts (wired in step 7b).
//   - `timer:set {seconds}` handler with a punitive, server-enforced rate
//     limiter (values from RULES.TIMER_RATE_LIMIT):
//       * rolling WINDOW_MS (30s) window of change attempts per connection;
//       * the 11th change inside the window -> BAN_MS (60s) ban;
//       * the next violation (an attempt during OR after that ban) ->
//         ESCALATED_BAN_MS (1800s) ban;
//       * further violations HOLD at the 30-minute ban (no extension, no
//         demotion back to 60s).
//     Banned connections receive `timer:error {remainingSeconds}` on every
//     blocked attempt.
//
// Invalid-seconds policy (documented choice): seconds must be one of
// RULES.TIMER_OPTIONS or null (unlimited); anything else is SILENTLY IGNORED —
// not stored, not answered (the locked `timer:error` contract is reserved for
// rate-limit bans) and it does NOT count toward the rate-limit window.
//
// Step 7b (this file): full event wiring — profile / pairing / rooms / games.
//   Inbound:  profile:set, match:quick, room:create, room:join, game:stroke,
//             game:guess, game:giveup, round:next, game:leave
//             (plus 7a's timer:set, step 9's game:submit, step 16's
//             game:startRound).
//   Outbound: paired, room:created, turn:start, game:stroke, game:guess,
//             turn:end, round:end (ASYNC-only round-end note, step 15f),
//             game:end, game:left (plus 7a's timer:error).
//
// Documented decisions (step 7b):
//   - profile:set rejection policy: invalid username or unknown countryCode ->
//     `profile:error {reason: 'invalid-username'|'invalid-country'}` (an error
//     emit of our choice — `timer:error` stays reserved for rate-limit bans).
//     Pairing events (match:quick / room:create / room:join) WITHOUT a stored
//     profile are IGNORED: the locked `paired` payload needs username+flag, so
//     a valid profile is required before matchmaking.
//   - Effective timer per player: preference never set ->
//     RULES.DEFAULT_TIMER_SECONDS (60); explicitly set null -> unlimited.
//     A game uses ONE shared timer (locked assumption); when the two players'
//     effective values differ, the SHORTER wins (null = Infinity), so the
//     shared turn timer never outlasts either player's preference.
//   - game:stroke relay: `game:stroke {x, y, last, color, size, from}` is
//     broadcast to BOTH players; `from` is the sender's socket.id (clients
//     ignore their own strokes by id). Only the current drawer may draw;
//     malformed payloads are ignored.
//   - game:guess: text is normalized server-side (trim -> lowercase -> strip
//     non-letters) and validated via rules.applyGuess BEFORE the
//     `game:guess {username, text, correct}` broadcast; a correct guess then
//     drives GameRoom.guess() (turn:end / next turn / game:end). Only the
//     current guesser may guess; anything else is ignored.
//   - game:giveup: accepted ONLY from the current drawer of an UNLIMITED game
//     (timerSeconds === null); any other sender or game is ignored (no emit).
//     Routed to GameRoom.giveUp() — the giveup word reveal lives there and is
//     never bypassed (the word is otherwise never broadcast).
//   - Cleanup: `game:end` and disconnect run the same path — pairing.leave for
//     both players + games-map removal; disconnect additionally aborts the
//     running room (GameRoom.abort clears its timers and silences it).
//
// Round-flow (PLAN-round-flow step 2):
//   - round:next: idempotent one-vote-per-player-per-wait — accepted only
//     while GameRoom.waitingForNext and the sender is one of the two players;
//     markRoundReady() dedupes an already-set slot itself.
//   - game:leave (Home button): the leaver STAYS CONNECTED. Both games-map
//     entries are deleted FIRST (so a concurrent/duplicate leave is a no-op),
//     then room.abort(), pairing.leave for both, and `game:left` goes to the
//     REMAINING player's socket only — the leaver gets no emit. Payload:
//     `{username}` (leaver's username from the profiles map, '' if unknown)
//     so the remaining player's toast can name the quitter (polish step 3).
//   - During the wait, game:stroke / game:guess / game:giveup are IGNORED
//     (assumption 9 — rules state has already advanced to the next round).
//   - GameRoom gets advanceDelayMs from ROUND_ADVANCE_MS env (default 60000;
//     non-finite/negative falls back) so smoke.mjs can exercise the wait.
//
// Async-play (PLAN-async-play step 3): device identity.
//   - `player:identify {deviceId}` arrives once per connection (client step
//     2), typically BEFORE profile:set — the deviceId is held in a per-socket
//     Map until the profile entry exists, then rides along with it (merged
//     in-place if identify lands after profile:set). Invalid payloads are
//     silently ignored. `sockets`/`profiles`/`games` stay keyed by socket.id
//     for live relay; identity-based re-keying is later steps' work
//     (doc 01 §1.2, §5.2-4).
//
// Async-play (PLAN-async-play step 5): recording tap on game:stroke.
//   - Minimal async marker: `asyncRooms` — a Set of room codes marked async
//     (steps 6-10 mark rooms; EMPTY today, so the tap is INERT for sync
//     rooms and the live relay path is byte-for-byte unchanged).
//   - Games entries carry `code` (the room code, from the joiner's validated
//     `room:join` payload) so a marked room's record can be keyed by code;
//     quick-match games have no code (null) and cannot be marked yet.
//   - The tap runs AFTER the `game:stroke` broadcast and only past all
//     in-round fences (waitingForNext / phase / drawer / payload
//     validation), appending `{x,y,last,color,size}` to the room's
//     `{recordings: [...]}` record via getStore() (doc 01 §2.1/§2.5).
//     Recordings never carry the word (doc 01 §4.5).
//
// Async-play (PLAN-async-play step 8a): recording key + async code helper.
//   - The recording tap writes under `code + ':rec'` — the bare code is
//     reserved for async state (step 8b). `ensureAsyncCode()` assigns a
//     5-char code to quick-match games (entry.code === null); INERT until
//     step 8b wires the mode branch.
//
// Async-play (PLAN-async-play step 8b): mode branch + disconnect branch.
//   - Mode branch (startGame): both sockets live -> sync GameRoom flow,
//     verbatim. Counterpart absent from `sockets` -> async round INSTEAD:
//     ensureAsyncCode + asyncRooms mark, a wall-clock record built via
//     asyncRound.startAsyncTurn, persisted under the BARE code (':rec' stays
//     recordings-only). turn:start mirrors GameRoom's targeted copies (drawer
//     carries the word, guesser never does) minus live-timer behavior. No
//     GameRoom, no timers (doc 01 §4.3; assumption 7a).
//   - Disconnect branch: async-marked games keep profile/games/record — the
//     player is marked offline (socket out of live presence) and the round
//     resumes via fetch-on-connect (step 10) + the store sweeper; sync games
//     abort exactly as before (doc 01 §5.2-2/§5.2-3).
//
// Async-play (PLAN-async-play step 9): game:submit + async recording.
//   - `game:submit` (early "send it") applies to ASYNC games only (entry.code
//     set + asyncRooms-marked — D-1 fix: no room-null check; asyncRooms
//     membership is the authoritative async signal, see the gate comments):
//     the active drawer seals via
//     asyncRound.submitTurn — idempotent, only the drawing phase seals — the
//     record is persisted under the bare code, and the guesser (if online)
//     gets a word-free `room:updated` (word is revealed only at resolution —
//     the turn:end discipline). No timers (D-4): the sealed record WAITS in
//     subPhase 'guessing' with endsAt null until the guesser starts the guess
//     timer (game:startRound → asyncRound.startGuessTurn); the guess timer is
//     the SAME timerSeconds; expiry = lose the round via the sweeper's
//     auto-resolution. Sync games are untouched (unlimited giveup stays in
//     game:giveup — game:submit returns early for them).
//   - Carry-forward (8b flag): the `game:stroke` fence `if (!entry?.room ...)`
//     rejected async entries (entry.room === null), leaving `:rec` empty.
//     Async-marked games now record segments under `code + ':rec'` exactly
//     like sync rooms do (recordAsyncSegment, fenced to valid in-round
//     drawing); the sync path is byte-for-byte unchanged.
//
// Async-play (PLAN-async-play step 9b): room codes + segment recording.
//   - startGame assigns a room code to EVERY game via ensureAsyncCode (quick-
//     match games used to be code=null), and game:stroke records segments under
//     `code + ':rec'` for ALL games (sync included) — additive AFTER the
//     verbatim broadcast/relay, so the live path is byte-for-byte unchanged.
//   - game-modes step 5 (A6): the 9b sync→async CONVERSION ON DISCONNECT IS
//     REMOVED — a sync disconnect now PAUSES the game in place (GameRoom
//     pause() + entry.paused, `room:paused` to the remaining player); a
//     second disconnect destroys it (A3). asyncRooms stays the authoritative
//     async marker, populated only at startGame's async branch (X8).
//
// Async-play (PLAN-async-play step 10): fetch-on-connect room snapshot.
//   - Device-id-keyed lookup: games entries now carry `deviceIds: [idA, idB]`
//     (filled at startGame from the deviceIds map / profiles, refreshed in
//     `player:identify` — pairing may precede identify — and at the sync
//     pause in the disconnect handler). The games Map is NOT re-keyed (later steps'
//     work); lookup scans entries for the identified deviceId.
//   - Trigger: `player:identify` and `profile:set` call maybeSendSnapshot();
//     at most ONE snapshot per connection (snapshotSent guard, cleared on
//     disconnect). Live SYNC games get NO snapshot — normal live flow
//     continues (a sync disconnect PAUSES the game per game-modes step 5;
//     resume is identity-driven, step 6 — the brief reconnect race before the
//     old socket's disconnect fires is a known limitation deferred to the
//     identity-based re-keying step).
//   - Snapshot: {mode:'async', code, phase (record subPhase: drawing|guessing|
//     done), role, round, turns, wordLength, score, deadline (endsAt|null),
//     opponentOnline}. A sweepDeadlines on-access read resolves expired
//     deadlines BEFORE the snapshot (no timers). WORD SECRECY (doc 01 §4.5):
//     the guesser payload is built from asyncRound.guesserView fields only —
//     NEVER carries the word. The drawer copy MAY carry the word (consistent
//     with the turn:start drawer-copy discipline). `segments` (own recorded
//     strokes from `code + ':rec'`) go ONLY to the returning player who IS the
//     current drawer mid-draw, so resume replays just their own strokes.
//   - opponentOnline: the opponent's games-entry socket is live, or a live
//     socket carries the opponent's deviceId (opponent reconnected under a
//     new socket id).
//
// Async-play (PLAN-async-play step 11a-i): async guess routing (doc 01 §4.2).
//   - `game:guess` gains an async branch (ASYNC games ONLY — entry.code set +
//     asyncRooms-marked, mirroring game:submit's gate; D-1 fix: no room-null
//     check — asyncRooms membership is the authoritative async signal):
//     the guesser's normalized text goes through asyncRound.guessTurn (rules.js
//     applyGuess + endTurn scoring; wrong guesses are no-ops), the resolved
//     record is persisted under the BARE code, and the `game:guess
//     {username, text, correct}` relay mirrors the sync path. On a correct
//     guess: `game:end` when the game is over, otherwise targeted `turn:start`
//     copies (drawer carries the word, guesser never does — turn:start
//     discipline). No timers: expiry stays with the store sweeper (assumption
//     7a). Routing only — guesser `:rec` segment delivery is step 11a-ii;
//     the sync guess path below is byte-for-byte unchanged.
//
// Async-play (PLAN-async-play step 11a-ii): guesser `:rec` delivery (doc 01 §4.4).
//   - The guesser's `room:snapshot` now carries `segments` — the `code + ':rec'`
//     recording (drawing data, never the word) — so the guesser can replay/watch
//     the drawing on reconnect (fetch-on-connect).
//   - On seal (`game:submit`), the guesser's targeted `room:updated
//     {phase:'guessing', ...guesserView}` now also carries `segments` (the
//     just-completed drawing); delivered only when the guesser is online.
//   - `:rec` is a CUMULATIVE per-game recording (no per-segment round marker,
//     no per-round reset — the step 5/9b shape), so `segments` includes earlier
//     rounds' strokes too. True per-round slicing would need round markers on
//     segments or a boundary tracked in asyncRound.sweepDeadlines — deferred
//     (11b/owner). guesserView is reused as-is (view fields unchanged); the
//     recording is read from the `:rec` store record via the existing accessor
//     pattern (recordAsyncSegment). Deadline-expiry (sweepDeadlines) had NO
//     existing notify seam — superseded by step 15e below (drawing-phase
//     expiry auto-seals through the shared notifySealed seam).
//
// Async-play (PLAN-async-play step 16, out-of-plan owner-approved D-2+D-4):
// guesser "start round" + per-round `:rec` truncate.
//   - NEW inbound event `game:startRound` (the guesser's "start round" action,
//     D-4; client button + wire built in 11b): same relaxed async gate as
//     game:guess (entry.code set + asyncRooms-marked — D-1 fix: no room-null
//     check; converted games are the primary case), guesser auth
//     (entry.players[record.state.guesser] === socket.id), record read from
//     the BARE code key. startGuessTurn sets endsAt = timerSeconds (null =
//     unlimited) + guessStarted = true; the record is persisted under the
//     BARE code and the GUESSER ALONE gets `room:updated` carrying guesserView
//     (endsAt + guessStarted drive the 11b countdown/button; the drawer is NOT
//     notified — minimal). PRE-START GUESS HOLD (v1 = no dedicated feedback):
//     a guess before the start is rejected by guessTurn (room unchanged),
//     persisted harmlessly, and relays NO resolution — the 11a-i branch's
//     correct-guess notification only fires on a round/phase change (the
//     game:guess echo itself fires correct:false, exactly like any wrong
//     guess); the 11b UI enforces button-first.
//   - D-2 server side: `code + ':rec'` is truncated to {recordings: []} at
//     round RESOLUTION — the drawing must be wiped before the next round
//     (owner directive): (a) the correct-guess seam in game:guess (BEFORE the
//     resolution notify), (b) the on-access sweepDeadlines seam (each resolved
//     {code, room}; unresolved results keep the existing discard behavior).
//     NOT at seal (game:submit) — the guesser must keep watching the current
//     round's recording during the guessing phase. This supersedes the 11a-ii
//     cumulative caveat above: after a resolution, `segments` covers only the
//     current round's strokes.
//   - Step 17 (D-3): ONE shared sweep-resolution seam — `sweepResolve
//     (resolved)`, exposed on the register return value so the PERIODIC store
//     sweeper (index.js onSweep) can use it too. Both sweepDeadlines callers
//     now route through it: given the resolved records [{code, room}] it
//     returns, it (a) truncates each resolved code's `:rec` to
//     {recordings: []} (step-16 shape) and (b) NOTIFYs online clients
//     mirroring the 11a-i correct-guess resolution notify — `game:end
//     {score,round,turns}` broadcast when the game ended, else targeted
//     `turn:start` copies (the NEW drawer carries the word, the guesser never
//     does; rules.js advance() swaps roles). Offline players need nothing —
//     the fetch-on-connect snapshot covers them on reconnect. Double-emit is
//     impossible: the game:guess correct path resolves + persists at guess
//     time (endsAt rebased to the FUTURE drawing deadline, or the phase left
//     'playing'), and sweepDeadlines skips both — a later sweep never
//     re-notifies the same resolution.
//
// Step 15e (out-of-plan, user-approved): auto-seal async recording at
// DRAWING-phase deadline expiry.
//   - sweepDeadlines (asyncRound.js) now BRANCHES on the expired record's
//     subPhase: a 'drawing' expiry AUTO-SEALS via submitTurn — the exact
//     game:submit seal transition (recording sealed, subPhase 'guessing',
//     endsAt/state.deadline null, guessStarted false; the guess timer is armed
//     only by the guesser's game:startRound — identical deadline
//     re-arm semantics as the submit seal) — and the record is returned with
//     a `sealed: true` marker. NO rules.js tick/giveUp runs: NO timeout loss
//     and NO seat swap (seat swaps belong to round RESOLUTION only — a
//     correct guess or a guessing-phase timeout, both unchanged). A
//     GUESSING-phase expiry keeps the existing resolution path untouched.
//   - sweepResolve's `sealed` branch: NO `:rec` truncate (the guesser replays
//     the sealed drawing to guess — truncation stays at round RESOLUTION) and
//     NO turn:start copies; the guesser gets the SHARED notifySealed
//     `room:updated {phase:'guessing', ...guesserView, segments}` — the
//     IDENTICAL payload game:submit emits (same helper). The client needs NO
//     change: the D-4 Start-round flow already handles it. Empty-canvas
//     behavior is identical too — neither seal path gates on `:rec` contents.
//
// Step 15f (out-of-plan, user-approved): async round-end banner with result
// and word.
//   - ASYNC rounds used to end SILENTLY: on resolution (correct guess /
//     guessing-phase timeout) the next round's turn:start copies arrived with
//     no round-end-like event (sync emits turn:end — game.js #onTurnEnded).
//     BOTH async resolution paths now broadcast a NEW `round:end` event
//     {reason:'correct'|'timeout', word, guesserUsername? (correct only)} to
//     BOTH players BEFORE the resolution notify (the targeted turn:start
//     copies or the final game:end): the round is over — both players learn
//     the RESULT + THE WORD (e.g. "Round over — time's up. The word was X").
//   - WORD SECRECY: `round:end` fires ONLY at resolution — the one intended
//     leak point (doc 01 §4.5 secrecy holds until now). Every pre-resolution
//     wire surface stays word-free (turn:start guesser copy, notifySealed
//     room:updated, guesser room:snapshot, game:guess echo) — unchanged.
//   - NEW event, not a turn:end reuse: sync's turn:end stays BYTE-IDENTICAL
//     (game.js untouched — smoke-sync/smoke-modes green by construction), and
//     the client's turn:end handler's sync-only side effects (round banner +
//     Next-round button + winner marking) never fire for async. The client
//     renders a feed-only note (pushFeed, persists while the next round
//     starts — no timers). Sync games never receive round:end, so no client
//     gating is needed.

import { RULES, applyGuess, createGame } from './rules.js'
import { startAsyncTurn, submitTurn, guesserView, sweepDeadlines, guessTurn, startGuessTurn } from './asyncRound.js'
import { getStore } from './roomStore.js'
import { COUNTRIES } from '../shared/countries.js'
import { GameRoom } from './game.js'
import * as pairing from './pairing.js'

const { WINDOW_MS, MAX_CHANGES, BAN_MS, ESCALATED_BAN_MS } = RULES.TIMER_RATE_LIMIT

// countryCode -> country entry ({code, name, flag, flagUrl, ...}), built once
// from the single source (PLAN Cross-step notes).
const countryByCode = new Map(COUNTRIES.map((c) => [c.code, c]))

/** Valid `timer:set` values: TIMER_OPTIONS (30|60|90|210) or null (unlimited). */
export function isValidTimerSeconds(seconds) {
  return seconds === RULES.UNLIMITED || RULES.TIMER_OPTIONS.includes(seconds)
}

/** Fail-safe game-mode normalization (game-modes A1): 'async' ONLY if exactly
 * 'async', else 'sync' — an absent/malformed lobby payload can never create an
 * async game. Mirrors pairing.js's private helper; handlers own entry.mode. */
function normalizeMode(mode) {
  return mode === 'async' ? 'async' : 'sync'
}

/** Room-code shape (game-modes A5): mirrors pairing.js's private CODE_PATTERN
 * (5 chars, locked alphabet, no O/0/I/1) — a malformed code fails fast as
 * `room:error 'not-found'` without touching pairing. */
const ROOM_CODE_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/

/**
 * Per-connection punitive rate limiter for `timer:set` attempts.
 * Pure factory with an injectable clock (default Date.now) for tests.
 *
 * check() -> {ok: true} on an allowed change, or
 *            {ok: false, remainingSeconds} on a blocked/violating attempt.
 *
 * Ladder: violation #1 -> 60s ban; violation #2 (attempt during or after the
 * first ban, or re-breaking the window) -> 1800s ban; violations >=3 hold at
 * the current ban (attempts inside an active ban never extend it).
 */
export function createRateLimiter(now = () => Date.now()) {
  const state = { attempts: [], banUntil: 0, violations: 0 }
  return {
    state,
    check() {
      const t = now()
      const inBan = t < state.banUntil
      if (!inBan) {
        // Rolling window: drop attempts older than WINDOW_MS, record this one.
        state.attempts = state.attempts.filter((ts) => t - ts < WINDOW_MS)
        state.attempts.push(t)
      }
      const overLimit = !inBan && state.attempts.length > MAX_CHANGES
      if (!inBan && !overLimit) return { ok: true }

      // Violation: attempt made during an active ban, or the attempt that
      // broke the rolling-window limit.
      state.violations += 1
      if (state.violations === 1) state.banUntil = t + BAN_MS
      else if (state.violations === 2) state.banUntil = t + ESCALATED_BAN_MS
      else if (!inBan) state.banUntil = t + ESCALATED_BAN_MS // hold at 1800s
      // else: inside the escalated ban — hold (keep the current ban as-is).
      return { ok: false, remainingSeconds: Math.ceil((state.banUntil - t) / 1000) }
    },
  }
}

/**
 * Timer preference store: socket.id -> seconds|null. Stored only; read when a
 * player's NEXT game is created (step 7b). Never mutated for a running game.
 */
export function createTimerPreferenceStore() {
  const prefs = new Map()
  return {
    prefs,
    set(socketId, seconds) {
      prefs.set(socketId, seconds)
    },
    get(socketId) {
      return prefs.get(socketId) ?? null
    },
    remove(socketId) {
      prefs.delete(socketId)
    },
  }
}

/**
 * Async-play step 8a: ensure a games entry carries a room code. Quick-match
 * games start with `code === null`; this assigns a fresh 5-char uppercase-
 * alnum code that does not collide with existing keys in the room store, and
 * stores it on the entry (both player socket ids share the entry object).
 * Returns the entry's code. INERT until step 8b wires the mode branch.
 */
export function ensureAsyncCode(entry) {
  if (!entry) return null
  if (entry.code != null) return entry.code
  const taken = new Set(getStore().keys())
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  let code = ''
  do {
    code = ''
    for (let i = 0; i < 5; i += 1) {
      code += alphabet[Math.floor(Math.random() * alphabet.length)]
    }
  } while (taken.has(code))
  entry.code = code
  return code
}

/**
 * Async-play step 9 (carry-forward from 8b): record a validated stroke for an
 * async game under `code + ':rec'` — the same record shape as the sync tap
 * ({recordings: [{x,y,last,color,size}]}; never carries the word, doc 01
 * §4.5). Fenced like the sync path: async record present, game playing,
 * drawing sub-phase (not yet sealed/guessed), sender is the current drawer
 * (per the async record's state.drawer), wall-clock drawing deadline not
 * expired, payload valid. Returns true when the segment was recorded.
 */
export function recordAsyncSegment(entry, socketId, payload) {
  if (!entry || entry.code == null) return false
  const store = getStore()
  const record = store.get(entry.code)
  if (!record?.state || record.state.phase !== 'playing') return false // ended/invalid
  if (record.subPhase !== 'drawing') return false // sealed or resolved: no strokes
  if (typeof record.endsAt === 'number' && Date.now() >= record.endsAt) return false // expired
  if (entry.players[record.state.drawer] !== socketId) return false // drawer only
  const { x, y, last, color, size } = payload ?? {}
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false
  if (last != null && (!Number.isFinite(last.x) || !Number.isFinite(last.y))) return false
  if (typeof color !== 'string' || !Number.isFinite(size)) return false
  const recKey = entry.code + ':rec'
  const rec = store.get(recKey) ?? { recordings: [] }
  if (!Array.isArray(rec.recordings)) rec.recordings = []
  rec.recordings.push({ x, y, last: last ?? null, color, size })
  store.set(recKey, rec) // get→modify→set (idle TTL refreshed)
  return true
}

/**
 * Register all socket handlers on `io`.
 * Optional {now} injects a clock into the rate limiters (tests only).
 * Returns {prefs, limiters, deviceIds, sweepResolve}. sweepResolve is the
 * async-play step-17 shared sweep-resolution seam: index.js feeds it the
 * periodic sweeper's resolved records via getStore's onSweep hook.
 */
export function register(io, { now } = {}) {
  const prefs = createTimerPreferenceStore()
  const limiters = new Map() // socket.id -> createRateLimiter()

  // Step 7b state: live sockets, stored profiles, and running games.
  // `games` maps BOTH players' socket ids to the SAME entry
  // ({room, players: [socketId, socketId], code}) so either side can look up
  // their game and validate drawer/guesser identity.
  const sockets = new Map() // socket.id -> socket
  const profiles = new Map() // socket.id -> {username, countryCode, flag, flagUrl, deviceId}
  const games = new Map() // socket.id -> {room, players, code}
  // Async-play step 5: minimal async marker — Set of room codes marked async
  // (PLAN-async-play steps 6-10 mark rooms; empty today, so the recording
  // tap in `game:stroke` is INERT for sync rooms — doc 01 §2.1/§2.5).
  const asyncRooms = new Set()
  // Async-play step 3: persistent device identity (doc 01 §1.2, §5.2-4).
  // `player:identify` typically arrives BEFORE profile:set, so the deviceId
  // is held here keyed by socket.id and merged into the profile entry on set.
  const deviceIds = new Map() // socket.id -> deviceId (string)
  // game-modes X7: identity-keyed profile store — profile:set mirrors the
  // profile under the player's deviceId (when known); player:identify
  // restores it for a reconnected socket that has no profile yet, so the
  // username survives a disconnect/rejoin WITHOUT re-entry (auto-rejoin).
  const deviceProfiles = new Map() // deviceId -> profile entry
  // Async-play step 10: at most one `room:snapshot` per connection (identify
  // AND profile:set both trigger the lookup; the guard dedupes). Cleared on
  // disconnect so a reconnect can snapshot again.
  const snapshotSent = new Set() // socket.id -> true

  const limiterFor = (socketId) => {
    let limiter = limiters.get(socketId)
    if (!limiter) {
      limiter = createRateLimiter(now)
      limiters.set(socketId, limiter)
    }
    return limiter
  }

  // Effective timer preference for a game start: never set -> DEFAULT (60);
  // explicitly stored null -> unlimited. (prefs.get() conflates unset with
  // null, so the raw Map is consulted — see header "effective timer".)
  const effectiveTimer = (socketId) =>
    prefs.prefs.has(socketId) ? prefs.get(socketId) : RULES.DEFAULT_TIMER_SECONDS

  // SYNC QUICK-MATCH only (async-play steps 4/4b): one shared timer from
  // BOTH players' stored preferences; on conflict the shorter wins
  // (null = Infinity). Both-null -> unlimited. Room-constructed games —
  // sync AND async — take the CREATOR's duration instead (S2b, doc 13
  // §1.3-2 — async branch in startGame, sync GameRoom ctor below);
  // quick-match pairs share one duration via the S2a queue, so min-of-both
  // is the same value for them anyway.
  const gameTimerSeconds = (idA, idB) => {
    const rank = (t) => (t === null ? Infinity : t)
    const min = Math.min(rank(effectiveTimer(idA)), rank(effectiveTimer(idB)))
    return min === Infinity ? RULES.UNLIMITED : min
  }

  // `paired {you:{id,username,flag,flagUrl}, opponent:{username,flag,flagUrl}, code, mode}`,
  // targeted. flagUrl included so Group A (custom-SVG) players render their
  // flag client-side — step 16b, out-of-plan user-approved fix.
  // game-modes X5: `code` rides the payload so EVERY game is URL-shareable
  // (`/?room=CODE`); quick-match games carry their generated code too
  // (startGame reorders ensureAsyncCode BEFORE sendPaired).
  // Step 15c2 (out-of-plan): `mode` ('sync'|'async' — entry.mode, normalized
  // at startGame) rides the payload too. paired ALWAYS precedes the first
  // turn:start, so the client knows the game mode before any client-side
  // async marker (asyncPhase) can exist — full round-1 coverage for the
  // async waiting-note gate (game.js).
  const sendPaired = (selfId, otherId, code = null, mode = 'sync') => {
    const s = sockets.get(selfId)
    const me = profiles.get(selfId)
    const op = profiles.get(otherId)
    if (!s || !me || !op) return
    s.emit('paired', {
      you: { id: selfId, username: me.username, flag: me.flag, flagUrl: me.flagUrl ?? null },
      opponent: { username: op.username, flag: op.flag, flagUrl: op.flagUrl ?? null },
      code,
      mode,
    })
  }

  const broadcast = (entry, name, payload) => {
    for (const pid of entry.players) sockets.get(pid)?.emit(name, payload)
  }

  // Pairing cleanup shared by natural game end and disconnect.
  const leavePairing = (entry) => {
    for (const pid of entry.players) pairing.leave(pid)
  }

  // Step 15e (out-of-plan, user-approved): find a games entry by room code —
  // shared by BOTH sweepResolve branches (resolution + auto-seal).
  const findEntryByCode = (code) => {
    for (const candidate of games.values()) {
      if (candidate.code === code) return candidate
    }
    return null
  }

  // Step 15e (out-of-plan, user-approved): the ONE shared seal notify — used by
  // BOTH the game:submit handler (the drawer's early "send it") and the sweep
  // auto-seal path (drawing-phase expiry, sweepResolve's sealed branch below).
  // Tell the guesser (if online) that the drawing is SEALED: payload
  // {phase:'guessing', ...guesserView(sealed), segments} — word-free (doc 01
  // §4.5); `segments` = the `code + ':rec'` recording (drawing data, cumulative
  // per game until a resolution truncates it — step 11a-ii/step 16 shape).
  // IDENTICAL for both paths — the client needs NO change: this is the exact
  // room:updated the D-4 guess flow (Start-round button + replay) already
  // handles for game:submit.
  const notifySealed = (entry, code, sealed) => {
    const store = getStore()
    const rec = store.get(code + ':rec')
    sockets.get(entry.players[sealed.state.guesser])?.emit('room:updated', {
      phase: 'guessing',
      ...guesserView(sealed),
      segments: Array.isArray(rec?.recordings) ? rec.recordings : [],
    })
  }

  // Async-play step 17 (D-3): the ONE shared sweep-resolution seam, used by
  // BOTH sweepDeadlines callers — the periodic store sweeper (index.js
  // onSweep, via the register return value) and the on-access read below
  // (step 16's truncate-only seam, now routed through here). Given the
  // resolved records [{code, room, sealed?}] sweepDeadlines returns
  // (room = the POST-resolution record — for `sealed: true` entries, the
  // POST-SEAL record):
  //   - `sealed` entries (step 15e, out-of-plan): drawing-phase expiry
  //     AUTO-SEALS — NOT a resolution: NO `:rec` truncate (the guesser replays
  //     the sealed drawing to guess) and NO turn:start copies; the guesser
  //     gets the SHARED notifySealed room:updated {phase:'guessing', segments}
  //     — the identical payload game:submit emits.
  //   - otherwise (a) TRUNCATES each resolved code's `:rec` to {recordings: []}
  //     — the step-16 shape (owner directive: the next round starts clean);
  //     (b) NOTIFYs online clients, mirroring the 11a-i correct-guess
  //     resolution notify: `game:end {score,round,turns}` broadcast when
  //     the game ended, else targeted `turn:start` copies — the NEW drawer
  //     (rules.js advance() swaps roles) carries the word, the guesser
  //     never does. Offline players need nothing: the fetch-on-connect
  //     snapshot covers them on reconnect.
  const sweepResolve = (resolved) => {
    const store = getStore()
    for (const { code, room, sealed } of resolved) {
      // Step 15e: auto-sealed drawing-phase expiry — seal notify only (see the
      // header block above); the record stays in subPhase 'guessing' with the
      // recording INTACT until the round resolves (correct guess / guessing
      // timeout / giveup), which truncates `:rec` as before.
      if (sealed) {
        if (!asyncRooms.has(code)) continue
        const sealedEntry = findEntryByCode(code)
        if (!sealedEntry) continue
        notifySealed(sealedEntry, code, room)
        continue
      }
      // (a) truncate — identical to the step-16 on-access seam shape.
      store.set(code + ':rec', { recordings: [] })
      // (b) notify — ASYNC games only (asyncRooms is the authoritative async
      // signal, D-1). Entry lookup by room code; no entry => nothing to
      // notify (covers offline/unknown games — reconnect resumes via the
      // snapshot).
      if (!asyncRooms.has(code)) continue
      const entry = findEntryByCode(code)
      if (!entry) continue
      const after = room?.state
      if (!after) continue
      // Step 15f (out-of-plan, user-approved): ASYNC round-end note — the
      // guessing-phase deadline expired without a correct guess (tick/giveUp
      // via asyncRound.sweepDeadlines). Broadcast {reason:'timeout', word} to
      // BOTH players BEFORE the resolution notify (the turn:start copies below
      // or the final game:end): the round is over — both players learn the
      // word (resolution is the ONLY wire leak point; doc 01 §4.5 secrecy
      // holds until now). `after.lastResult.word` is the ENDED round's word
      // (after.word would be the NEW round's). New event — sync turn:end
      // untouched; sync games never receive round:end.
      // Phase-2 step 6 (doc 13 §3.1 S5): ADDITIVE round:end payload —
      // `points` (points awarded this round; 0 on timeout) + `score`
      // (cumulative scores, player0/player1 seat order, username-keyed —
      // mirrors the sync turn:end score shape, game.js #onTurnEnded).
      // Existing fields and the event name are unchanged (doc 13 §3.4:
      // smoke-async round:end assertions keep passing).
      broadcast(entry, 'round:end', {
        reason: 'timeout',
        word: after.lastResult?.word ?? null,
        points: after.lastResult?.points ?? 0,
        score: entry.players.map((playerSocketId, i) => ({
          username: profiles.get(playerSocketId)?.username ?? '',
          points: after.score[i],
        })),
      })
      if (after.phase !== 'playing') {
        // Game over: minimal final-state broadcast (same payload as 11a-i).
        broadcast(entry, 'game:end', {
          score: [...after.score],
          round: after.round,
          turns: after.totalTurns,
        })
      } else {
        // New turn: targeted turn:start copies mirroring the 11a-i
        // resolution notify + startGame's async branch (drawer carries the
        // word, guesser never does); endsAt is the wall-clock deadline —
        // nothing is scheduled (assumption 7a: no auto-advance).
        const base = {
          round: after.round,
          turns: after.totalTurns,
          wordLength: after.wordLength,
          endsAt: after.deadline,
        }
        sockets.get(entry.players[after.drawer])?.emit('turn:start', {
          ...base,
          role: 'drawer',
          word: after.word,
        })
        sockets.get(entry.players[after.guesser])?.emit('turn:start', {
          ...base,
          role: 'guesser',
        })
      }
    }
  }

  // Async-play step 10: fetch-on-connect room snapshot (doc 01 §4.4/§4.5).
  // Resolves the identified device's games entry via the entry's deviceIds
  // and emits `room:snapshot` for ASYNC/converted games. Live sync games
  // (not async-marked) get NO snapshot — see the header's step-10 block.
  // No timers: an on-access sweepDeadlines resolves expired deadlines first.
  const maybeSendSnapshot = (socket) => {
    if (snapshotSent.has(socket.id)) return // one snapshot per connection
    const deviceId = deviceIds.get(socket.id)
    if (!deviceId) return
    let entry = null
    for (const candidate of games.values()) {
      if (Array.isArray(candidate.deviceIds) && candidate.deviceIds.includes(deviceId)) {
        entry = candidate
        break
      }
    }
    if (!entry || entry.code == null || !asyncRooms.has(entry.code)) return
    const store = getStore()
    // Async-play step 17 (D-3): route the on-access sweep through the SAME
    // shared seam as the periodic sweeper — sweepResolve truncates each
    // RESOLVED room's `:rec` (step-16 behavior) AND notifies online clients
    // (game:end / turn:start copies — 11a-i semantics). sweepDeadlines
    // returns only resolved records; records it skipped (unexpired etc.)
    // keep the existing discard-if-unresolved behavior. Runs BEFORE the
    // snapshot reads below, so a resolved round's stale strokes never leak
    // into the resumed snapshot.
    sweepResolve(sweepDeadlines(store))
    const record = store.get(entry.code)
    if (!record?.state) return // no async record (e.g. TTL-expired): nothing to resume
    const myIndex = entry.deviceIds.indexOf(deviceId)
    if (myIndex === -1) return
    const isDrawer = record.state.drawer === myIndex
    // Opponent presence: their games-entry socket is live, OR a live socket
    // carries their deviceId (they reconnected under a new socket id).
    const oppIndex = 1 - myIndex
    let opponentOnline = sockets.has(entry.players[oppIndex])
    if (!opponentOnline && entry.deviceIds[oppIndex]) {
      for (const [sid, dev] of deviceIds) {
        if (dev === entry.deviceIds[oppIndex] && sockets.has(sid)) {
          opponentOnline = true
          break
        }
      }
    }
    if (!isDrawer) {
      // Guesser-facing payload: guesserView fields only — wordLength, never
      // the word (doc 01 §4.5). Async-play step 11a-ii: `segments` carries the
      // `code + ':rec'` recording (drawing data, never the word) so the
      // guesser can replay/watch the drawing on reconnect. `:rec` is
      // cumulative per game (no round markers — step 5/9b shape), so this
      // includes earlier rounds' strokes too; per-round slicing is deferred
      // (header block, step 11a-ii).
      const view = guesserView(record)
      const rec = store.get(entry.code + ':rec')
      socket.emit('room:snapshot', {
        mode: 'async',
        code: entry.code,
        phase: record.subPhase, // 'drawing' | 'guessing' | 'done'
        role: 'guesser',
        round: view?.round ?? record.state.round,
        turns: record.state.totalTurns,
        wordLength: view?.wordLength ?? record.state.wordLength,
        score: view?.score ?? [...record.state.score],
        deadline: view?.endsAt ?? null,
        segments: Array.isArray(rec?.recordings) ? rec.recordings : [],
        opponentOnline,
      })
      snapshotSent.add(socket.id)
      return
    }
    // Drawer copy: MAY carry the word (turn:start discipline) + own recorded
    // segments from `code + ':rec'` for resume while mid-draw.
    const payload = {
      mode: 'async',
      code: entry.code,
      phase: record.subPhase,
      role: 'drawer',
      round: record.state.round,
      turns: record.state.totalTurns,
      wordLength: record.state.wordLength,
      score: [...record.state.score],
      deadline: typeof record.endsAt === 'number' ? record.endsAt : null,
      word: record.state.word,
      opponentOnline,
    }
    if (record.subPhase === 'drawing') {
      const rec = store.get(entry.code + ':rec')
      if (Array.isArray(rec?.recordings)) payload.segments = rec.recordings
    }
    socket.emit('room:snapshot', payload)
    snapshotSent.add(socket.id)
  }

  // game-modes steps 6+7 (X2): the SHARED resume path for a PAUSED sync
  // entry — identical semantics from BOTH rejoin triggers (player:identify
  // and room:join). The caller gates on `entry.room.paused &&
  // !asyncRooms.has(entry.code)`. Emits `game:resumed` to BOTH players only
  // when resume() === 'resumed' — word ONLY on the drawer's copy (turn:start
  // word-secrecy discipline); segments = the cumulative `code + ':rec'`
  // recording (both copies — the guesser must see the drawing too).
  // 'expired-resolved' (past deadline resolved as a timeout via tick(now) —
  // the turn:end flow already notified) and 'ended' (room aborted) emit
  // nothing (X2).
  const resumePausedGame = (entry) => {
    const result = entry.room.resume() // 'resumed' | 'expired-resolved' | 'ended'
    entry.paused = false
    if (result !== 'resumed') return
    const st = entry.room.state
    const rec = getStore().get(entry.code + ':rec')
    const base = {
      code: entry.code,
      waiting: entry.room.waitingForNext,
      round: st.round,
      turns: st.totalTurns,
      wordLength: st.wordLength,
      endsAt: st.deadline,
      segments: Array.isArray(rec?.recordings) ? rec.recordings : [],
    }
    entry.players.forEach((pid, i) => {
      const s = sockets.get(pid)
      if (!s) return
      s.emit('game:resumed', i === st.drawer ? { ...base, word: st.word } : base)
    })
  }

  // Create a game for a freshly paired pair. `code` is the room code when the
  // game came from a room (null for quick-match) — async-play step 5: it keys
  // the room's async record. `mode` ('sync'|'async') rides on the entry
  // (game-modes A1): explicit async games take the async branch BELOW from
  // match time (X8).
  // game-modes X5: the entry is built and ensureAsyncCode runs BEFORE
  // sendPaired, so EVERY game — quick-match included — carries a code and
  // `paired` can carry it (URL-shareable `/?room=CODE`). `paired` STILL goes
  // out before GameRoom construction (clients know their seats before the
  // constructor fires turn:start).
  const startGame = (idA, idB, code = null, mode = 'sync') => {
    if (!profiles.has(idA) || !profiles.has(idB)) return
    const entry = { room: null, players: [idA, idB], code, mode: normalizeMode(mode) }
    games.set(idA, entry)
    games.set(idB, entry)
    // Async-play step 10: device ids for the fetch-on-connect lookup (may be
    // null when identify has not landed yet — player:identify refreshes them).
    entry.deviceIds = [
      deviceIds.get(idA) ?? profiles.get(idA)?.deviceId ?? null,
      deviceIds.get(idB) ?? profiles.get(idB)?.deviceId ?? null,
    ]
    // Async-play step 9b: EVERY game carries a room code (quick-match used to
    // be code=null) — sync games record segments under `code + ':rec'` and
    // can convert to async on disconnect (BARE code reserved for async state;
    // ':rec' stays recordings-only). Room games already carry their code
    // (idempotent no-op here); the async branch below re-calls it harmlessly.
    ensureAsyncCode(entry)
    // X5: AFTER entry + ensureAsyncCode — both paired copies carry the code;
    // 15c2: + entry.mode (both copies carry the game mode).
    sendPaired(idA, idB, entry.code, entry.mode)
    sendPaired(idB, idA, entry.code, entry.mode)
    // Async-play step 8b: mode branch (doc 01 §4.3) — game-modes X8: explicit
    // async games (entry.mode === 'async') take this SAME branch from match
    // time; the socket-absent check remains as a defensive race net. Either
    // way the game runs ASYNC instead of the live flow: no GameRoom is
    // constructed (no live setTimeout, no both-ready wait); the round is a
    // wall-clock record driven by asyncRound.js + the store sweeper. Sync
    // (both live, mode 'sync') is unchanged.
    if (entry.mode === 'async' || !(sockets.has(idA) && sockets.has(idB))) {
      const asyncCode = ensureAsyncCode(entry)
      asyncRooms.add(asyncCode)
      // Async-play step 4 (S2b, doc 13 §1.3-2): async rooms use the ROOM
      // CREATOR's timer duration — idA is res.host from room:join — instead
      // of min-of-both. Quick-match pairs share ONE duration via the S2a
      // queue, so idA's effective timer is their shared value too. null
      // (unlimited) is passed through as-is: RULES.UNLIMITED === null and
      // createGame treats it as unlimited. The sync GameRoom below keeps
      // min-of-both (sync semantics unchanged).
      const state = createGame({ timerSeconds: effectiveTimer(idA) })
      const record = startAsyncTurn({ state, subPhase: 'drawing', endsAt: null })
      getStore().set(asyncCode, record) // bare code = async state; ':rec' = recordings
      // Turn info for the connected player — mirror GameRoom's targeted
      // turn:start copies (drawer carries the word, guesser never does),
      // minus live-timer behavior: endsAt is the wall-clock deadline and
      // nothing is scheduled (assumption 7a: no auto-advance).
      const s = record.state
      const base = {
        round: s.round,
        turns: s.totalTurns,
        wordLength: s.wordLength,
        endsAt: s.deadline,
      }
      sockets.get(entry.players[s.drawer])?.emit('turn:start', {
        ...base,
        role: 'drawer',
        word: s.word,
      })
      sockets.get(entry.players[s.guesser])?.emit('turn:start', {
        ...base,
        role: 'guesser',
      })
      return
    }
    // Round-end wait auto-advance delay (ms): env-overridable so smoke.mjs can
    // exercise it in seconds (PLAN round-flow assumption 1). Non-finite or
    // negative falls back to the 60s default.
    const rawAdvanceMs = Number(process.env.ROUND_ADVANCE_MS)
    const advanceDelayMs =
      Number.isFinite(rawAdvanceMs) && rawAdvanceMs >= 0
        ? rawAdvanceMs
        : 60_000
    entry.room = new GameRoom({
      players: [
        { id: idA, username: profiles.get(idA).username },
        { id: idB, username: profiles.get(idB).username },
      ],
      // Async-play step 4b (out-of-plan, user-approved): room-constructed
      // SYNC games use the ROOM CREATOR's effective timer — idA is res.host
      // from room:join. The `code` param is non-null ONLY for room games
      // (match:quick passes code=null, H:~1017); quick match keeps
      // min-of-both, which equals the common duration by the S2a
      // same-duration queue guarantee (doc 13 §1.3-1/2).
      timerSeconds:
        code !== null ? effectiveTimer(idA) : gameTimerSeconds(idA, idB),
      advanceDelayMs,
      onEvent: (name, payload, playerIndex) => {
        if (playerIndex === 0 || playerIndex === 1) {
          // Targeted copy (turn:start word secrecy is GameRoom's job).
          sockets.get(entry.players[playerIndex])?.emit(name, payload)
        } else {
          broadcast(entry, name, payload)
        }
        if (name === 'game:end') {
          // Natural end: both players leave pairing (room codes die) and the
          // games map is cleaned for both sides.
          for (const pid of entry.players) games.delete(pid)
          leavePairing(entry)
        }
      },
    })
  }

  io.on('connection', (socket) => {
    sockets.set(socket.id, socket)

    // ---- Async-play step 3: device identity ----
    // Binds the socket to a persistent deviceId (emitted once per connection
    // by the client, typically before profile:set). Invalid payloads are
    // silently ignored (consistent with the malformed-event policy). The
    // value is held here until profile:set merges it into the profile entry
    // (or merged in-place if it already exists). Async-play step 18: live
    // relay is STILL keyed by socket.id, but a RECONNECTED socket now gets
    // its games entry re-keyed to its fresh id here (see below).
    socket.on('player:identify', (payload = {}) => {
      const raw = payload?.deviceId
      if (typeof raw !== 'string') return
      const deviceId = raw.trim()
      if (!deviceId || deviceId.length > 128) return // sanity bound; ignore
      deviceIds.set(socket.id, deviceId)
      const profile = profiles.get(socket.id)
      if (profile) {
        profile.deviceId = deviceId
        // game-modes X7: keep the identity store fresh for the defensive
        // case where identify landed AFTER profile:set (deviceId was
        // unknown then, so profile:set could not write it).
        deviceProfiles.set(deviceId, profile)
      } else {
        // game-modes X7: the fresh socket has no profile yet — restore the
        // device's stored profile (written by profile:set under the
        // deviceId) so the username survives rejoin without re-entry.
        const saved = deviceProfiles.get(deviceId)
        if (saved) profiles.set(socket.id, { ...saved, deviceId })
      }
      // Async-play step 18: identity-based re-keying. `games` is keyed by the
      // ORIGINAL socket id (only startGame ever sets it), so a RECONNECTED
      // socket (fresh id, same deviceId) missed every action handler's
      // `games.get(socket.id)` — the snapshot READ path worked (deviceId
      // scan in maybeSendSnapshot) but actions (game:submit / game:guess /
      // game:startRound / game:stroke) did not. On a deviceId match, move the
      // entry under this socket's id, drop the stale key, and update the
      // players[] slot that held it (action auth compares players[] against
      // socket.id). Stale disconnects after re-keying are harmless: the old
      // sid's disconnect `games.get` misses, so it falls through to the
      // generic cleanup (all keyed by the dead sid — games.delete(oldSid)
      // is a no-op) and NEVER reaches the async/9b/abort branches, so the
      // async game is not corrupted or aborted. SYNC entries are re-keyed
      // too: skipping them would strand a game whose 9b conversion lands
      // AFTER identify already ran (conversion keeps the entry under the old
      // sid); a live sync game whose player re-identifies simply keeps
      // playing (its async gates stay shut — no snapshot, no async routing).
      for (const [key, candidate] of games.entries()) {
        if (key === socket.id) continue
        if (!Array.isArray(candidate.deviceIds)) continue
        const idx = candidate.deviceIds.indexOf(deviceId)
        if (idx === -1) continue
        const staleSid = candidate.players[idx]
        games.set(socket.id, candidate)
        if (staleSid !== socket.id) {
          games.delete(staleSid)
          candidate.players[idx] = socket.id
          // game-modes X7: delete the stale sid's profile during re-keying
          // (the dead socket's profile entry is superseded; the live
          // device's profile was restored above from deviceProfiles, if any).
          profiles.delete(staleSid)
        }
        break // first match wins (same order as maybeSendSnapshot's scan)
      }
      // Async-play step 10: keep the games entry's device ids fresh (pairing
      // may have preceded identify) and resume any async game for this device.
      const entry = games.get(socket.id)
      if (entry && Array.isArray(entry.deviceIds)) {
        const idx = entry.players.indexOf(socket.id)
        if (idx !== -1) entry.deviceIds[idx] = deviceId
      }
      // game-modes step 6 (X2): identity-based resume — a PAUSED sync entry
      // whose device just re-identified unfreezes here. CRITICAL GATE: only
      // `entry.room.paused` triggers resume; a LIVE (not paused) sync game
      // stays a NO-OP (smoke-sync re-identifies mid-game — the gate stays
      // shut). Async entries never pause (their disconnect branch returns
      // before the step-5 pause branch), so the asyncRooms guard is a
      // defensive net, not a live route. Step 7 (A5): room:join uses the
      // SAME gate + resumePausedGame — one shared resume semantics.
      if (entry && entry.room && entry.room.paused && !asyncRooms.has(entry.code)) {
        resumePausedGame(entry)
      }
      maybeSendSnapshot(socket)
    })

    // ---- Step 7a: timer preference layer ----
    socket.on('timer:set', (payload = {}) => {
      const seconds = payload?.seconds
      // Invalid seconds: silently ignored (policy documented in the header).
      if (!isValidTimerSeconds(seconds)) return
      const verdict = limiterFor(socket.id).check()
      if (!verdict.ok) {
        socket.emit('timer:error', { remainingSeconds: verdict.remainingSeconds })
        return
      }
      // Valid change: stored only — never applied to a running game.
      prefs.set(socket.id, seconds)
    })

    // ---- Step 7b: profile ----
    socket.on('profile:set', (payload = {}) => {
      const username =
        typeof payload?.username === 'string' ? payload.username.trim() : ''
      if (username.length < 1 || username.length > 30) {
        socket.emit('profile:error', { reason: 'invalid-username' })
        return
      }
      const country =
        typeof payload?.countryCode === 'string'
          ? countryByCode.get(payload.countryCode)
          : undefined
      if (!country) {
        socket.emit('profile:error', { reason: 'invalid-country' })
        return
      }
      const profileEntry = {
        username,
        countryCode: country.code,
        flag: country.flag ?? null,
        flagUrl: country.flagUrl ?? null,
        deviceId: deviceIds.get(socket.id) ?? null, // async-play step 3
      }
      profiles.set(socket.id, profileEntry)
      // game-modes X7: also store the profile under the player's deviceId
      // when the device id is known — player:identify restores it for a
      // reconnected socket (identity-aware auto-rejoin; the stale sid's
      // profile is deleted during re-keying).
      if (profileEntry.deviceId) deviceProfiles.set(profileEntry.deviceId, profileEntry)
      // Async-play step 10: second fetch-on-connect trigger (deduped by the
      // snapshotSent guard — at most one snapshot per connection).
      maybeSendSnapshot(socket)
    })

    // ---- Step 7b: pairing (requires a stored profile — see header) ----
    // game-modes: the lobby's mode rides the payload (A1/A2); fail-safe
    // normalization means no/odd mode value is 'sync'.
    socket.on('match:quick', (payload = {}) => {
      if (!profiles.has(socket.id)) return
      const mode = normalizeMode(payload?.mode)
      // Async-play step 4 (step-3 gap fix): pass the player's EFFECTIVE timer
      // (unset -> DEFAULT_TIMER_SECONDS; stored null -> unlimited bucket) into
      // the S2a same-duration queue — without it the queue key is inert.
      const pair = pairing.quickMatch(socket.id, mode, effectiveTimer(socket.id))
      if (pair) startGame(pair[0], pair[1], null, mode)
    })

    socket.on('room:create', (payload = {}) => {
      if (!profiles.has(socket.id)) return
      const code = pairing.createRoom(socket.id, payload?.mode)
      if (!code) return // already in a room
      socket.emit('room:created', { code })
    })

    // game-modes A5: room:join is the SINGLE rejoin entry point — resolution
    // order: (1) scan `games` by the sender's deviceId FIRST (paused sync →
    // resume via the step-6 shared path; async-marked / live entry → no-op,
    // NO second `paired`); (2) fresh pairing join → startGame; (3) failure →
    // `room:error {reason: 'not-found' | 'full'}` (malformed code →
    // 'not-found').
    socket.on('room:join', (payload = {}) => {
      if (!profiles.has(socket.id)) return
      // (1) deviceId-first scan — same order as maybeSendSnapshot's.
      const deviceId = deviceIds.get(socket.id)
      if (deviceId) {
        for (const candidate of games.values()) {
          if (!Array.isArray(candidate.deviceIds)) continue
          if (!candidate.deviceIds.includes(deviceId)) continue
          // Paused sync entry → resume via the step-6 shared path (same
          // semantics as identify — X2).
          if (candidate.room && candidate.room.paused && !asyncRooms.has(candidate.code)) {
            resumePausedGame(candidate)
            return
          }
          // Async-marked entry → the snapshot was already sent by
          // player:identify (snapshotSent dedupes); live entry for this
          // device → no-op. Either way: NO fresh join, NO second `paired`.
          return
        }
      }
      // (2) Fresh join by room code. Malformed/unknown codes are 'not-found'
      // (A5 step 3) — ROOM_CODE_RE mirrors pairing.js's private CODE_PATTERN
      // so a malformed payload never touches pairing.
      const code = typeof payload?.code === 'string' ? payload.code : ''
      if (!ROOM_CODE_RE.test(code)) {
        socket.emit('room:error', { reason: 'not-found' })
        return
      }
      const res = pairing.joinRoom(socket.id, code)
      // A truthy res means the joiner's code matched a real room, so it is
      // safe to carry it onto the entry (async-play step 5 record key).
      // game-modes A2: the joiner silently inherits the ROOM's mode (res.mode)
      // — their own lobby selector is ignored for joining.
      if (res) {
        startGame(res.host, res.guest, code, res.mode)
        return
      }
      // (3) Failure: 'full' when the code maps to a live/paused games entry —
      // pairing rooms exist exactly while their game does (leavePairing on
      // game:end/destroy; pairing.js exposes no room inspection, so the
      // handler's own games map is the truth source) — else 'not-found'
      // (stale/finished/unknown code).
      let full = false
      for (const candidate of games.values()) {
        if (candidate.code === code) {
          full = true
          break
        }
      }
      socket.emit('room:error', { reason: full ? 'full' : 'not-found' })
    })

    // ---- Step 7b: in-game relay ----
    socket.on('game:stroke', (payload = {}) => {
      const entry = games.get(socket.id)
      if (!entry) return
      // Async-play step 9 (carry-forward from 8b): async entries have no
      // GameRoom (entry.room === null) — the old `!entry?.room` fence
      // rejected them, leaving `:rec` empty. Async-marked games record
      // segments under `code + ':rec'` exactly like the sync tap does.
      if (entry.code != null && asyncRooms.has(entry.code)) {
        const recorded = recordAsyncSegment(entry, socket.id, payload)
        // Step 15a (out-of-plan, user-approved): echo the recorded stroke to
        // the SENDER'S socket ONLY — the client paints the canvas exclusively
        // from `game:stroke` echoes (public/js/game.js renderStroke), so
        // without this echo the async drawer sees a blank canvas ("cannot
        // draw"). Payload shape mirrors the sync broadcast below. Sender-only
        // by design: async strokes stay private until replay — the guesser
        // must keep receiving ZERO async echoes (scripts/smoke-modes.js
        // asserts that). recordAsyncSegment validates the payload before
        // returning true, so the echoed values are guaranteed valid here.
        if (recorded) {
          const { x, y, last, color, size } = payload ?? {}
          sockets.get(socket.id)?.emit('game:stroke', {
            x,
            y,
            last: last ?? null,
            color,
            size,
            from: socket.id,
          })
        }
        return
      }
      // Sync fence — verbatim from before step 9.
      if (!entry.room || entry.room.aborted) return
      if (entry.room.paused) return // game-modes X4: frozen while paused
      const room = entry.room
      if (room.waitingForNext) return // round-end wait: ignore in-game relays
      if (room.state.phase !== 'playing') return
      if (entry.players[room.state.drawer] !== socket.id) return // drawer only
      const { x, y, last, color, size } = payload ?? {}
      if (!Number.isFinite(x) || !Number.isFinite(y)) return
      if (last != null && (!Number.isFinite(last.x) || !Number.isFinite(last.y))) return
      if (typeof color !== 'string' || !Number.isFinite(size)) return
      broadcast(entry, 'game:stroke', {
        x,
        y,
        last: last ?? null,
        color,
        size,
        from: socket.id,
      })
      // Async-play step 9b: record segments for ALL games (sync included)
      // under `code + ':rec'` (doc 01 §2.1/§2.5). Additive AFTER the verbatim
      // broadcast/relay above — the live path is byte-for-byte unchanged —
      // and only here, past every in-round fence (waitingForNext / phase /
      // drawer / payload validation), so only valid in-round segments are
      // recorded. Every game carries a code (step 9b startGame), so this also
      // preserves the drawing in progress for sync→async conversion on
      // disconnect. Record: {recordings: [{x,y,last,color,size}]}; never
      // carries the word (doc 01 §4.5).
      if (entry.code != null) {
        const store = getStore()
        const recKey = entry.code + ':rec'
        const record = store.get(recKey) ?? { recordings: [] }
        if (!Array.isArray(record.recordings)) record.recordings = []
        record.recordings.push({ x, y, last: last ?? null, color, size })
        store.set(recKey, record) // get→modify→set (idle TTL refreshed)
      }
    })

    socket.on('game:guess', (payload = {}) => {
      const entry = games.get(socket.id)
      // Async-play step 11a-i: async guess routing (doc 01 §4.2) — ASYNC
      // games ONLY (entry.code set + asyncRooms-marked; D-1 out-of-plan fix:
      // the room-null check was dropped — asyncRooms membership is the
      // authoritative async signal: asyncRooms.add runs only at async marking
      // (startGame async branch, where entry.room is null anyway; 9b
      // conversion, which KEEPS the aborted room on entry.room), and live
      // sync games never join the Set — so converted games route here and no
      // live sync game can). The guesser's normalized text goes through
      // asyncRound.guessTurn (rules.js applyGuess + endTurn scoring; wrong
      // guesses are no-ops), the resolved record is persisted under the BARE
      // code, and the relay/resolution notifications mirror the sync path.
      // Routing only — guesser `:rec` segment delivery is step 11a-ii. Sync
      // entries fall through to the verbatim fence below (async entries are
      // room-less or carry an ABORTED room, so the fence never accepts them).
      if (entry && entry.code != null && asyncRooms.has(entry.code)) {
        const store = getStore()
        const record = store.get(entry.code)
        // Authorization: live playing record + the sender is the CURRENT
        // guesser (mirrors game:submit's drawer check). The word check lives
        // in rules.js applyGuess — the guesser never sees the word
        // (doc 01 §4.5 word secrecy).
        if (!record?.state || record.state.phase !== 'playing') return
        if (typeof record.endsAt === 'number' && Date.now() >= record.endsAt) return // expired; the sweeper handles it (drawing-phase expiry AUTO-SEALS — step 15e)
        if (entry.players[record.state.guesser] !== socket.id) return // guesser only
        // Phase-2 step 5 (doc 13 §3.1 S4): guesses are only accepted while
        // the guessing sub-phase is live AND the guesser has started the
        // round timer — otherwise SILENT DROP (room unchanged, no relay to
        // the drawer, no error event to the guesser). guessTurn already
        // rejects pre-start guesses internally (asyncRound.js D-4, AR:131) —
        // this handler-level guard also covers the drawing-phase case, which
        // guessTurn would otherwise fall through to applyGuess.
        if (record.subPhase !== 'guessing' || record.guessStarted !== true) return
        // Normalize exactly like the sync path (trim -> lowercase -> strip
        // non-letters); applyGuess normalizes again (idempotent).
        const text =
          typeof payload?.text === 'string'
            ? payload.text.trim().toLowerCase().replace(/[^a-z]/g, '')
            : ''
        if (!text) return
        const before = record.state
        const next = guessTurn(record, text)
        const after = next.state
        // Same correctness criterion as the sync path: a correct guess
        // advances the round (or ends the game); a wrong guess is a no-op.
        const correct = after.round !== before.round || after.phase !== before.phase
        store.set(entry.code, next) // persist the advanced record (bare code)
        const username = profiles.get(socket.id)?.username ?? ''
        broadcast(entry, 'game:guess', { username, text, correct })
        if (correct) {
          // Async-play step 16 (D-2 server side): the turn resolved — wipe
          // this round's recording (`:rec` → []) BEFORE the resolution
          // notify, so the next round starts from a clean replay (owner
          // directive). Same bare-code key convention as the async state.
          store.set(entry.code + ':rec', { recordings: [] })
          // Step 15f (out-of-plan, user-approved): ASYNC round-end note —
          // broadcast {reason:'correct', word, guesserUsername} to BOTH
          // players BEFORE the resolution notify (the turn:start copies below
          // or the final game:end): the round is over — both players learn the
          // word (resolution is the ONLY wire leak point; doc 01 §4.5 secrecy
          // holds until now). `before.guesser` is the PRE-advance guesser
          // (advance swaps roles); `after.lastResult.word` is the ENDED round's
          // word (after.word would be the NEW round's). New event — sync
          // turn:end untouched; sync games never receive round:end.
          // Phase-2 step 6 (doc 13 §3.1 S5): ADDITIVE round:end payload —
          // `points` (points the guesser earned this round) + `score`
          // (cumulative scores, player0/player1 seat order, username-keyed —
          // mirrors the sync turn:end score shape, game.js #onTurnEnded).
          // Existing fields and the event name are unchanged.
          broadcast(entry, 'round:end', {
            reason: 'correct',
            word: after.lastResult?.word ?? null,
            guesserUsername: profiles.get(entry.players[before.guesser])?.username ?? '',
            points: after.lastResult?.points ?? 0,
            score: entry.players.map((playerSocketId, i) => ({
              username: profiles.get(playerSocketId)?.username ?? '',
              points: after.score[i],
            })),
          })
          // Correct guess — notify (word-free guesser views; drawer copies
          // may carry the word — turn:start discipline).
          if (after.phase !== 'playing') {
            // Game over: minimal final-state broadcast (async game:end has
            // no GameRoom payload precedent yet).
            broadcast(entry, 'game:end', {
              score: [...after.score],
              round: after.round,
              turns: after.totalTurns,
            })
          } else {
            // New turn: targeted turn:start copies mirroring startGame's
            // async branch (drawer carries the word, guesser never does);
            // endsAt is the wall-clock deadline — nothing is scheduled
            // (assumption 7a: no auto-advance).
            const base = {
              round: after.round,
              turns: after.totalTurns,
              wordLength: after.wordLength,
              endsAt: after.deadline,
            }
            sockets.get(entry.players[after.drawer])?.emit('turn:start', {
              ...base,
              role: 'drawer',
              word: after.word,
            })
            sockets.get(entry.players[after.guesser])?.emit('turn:start', {
              ...base,
              role: 'guesser',
            })
          }
        }
        return
      }
      if (!entry?.room || entry.room.aborted) return
      if (entry.room.paused) return // game-modes X4: frozen while paused
      const room = entry.room
      if (room.waitingForNext) return // round-end wait: ignore in-game relays
      if (room.state.phase !== 'playing') return
      if (entry.players[room.state.guesser] !== socket.id) return // guesser only
      // Normalize server-side (trim -> lowercase -> strip non-letters), then
      // validate via rules BEFORE broadcasting.
      const text =
        typeof payload?.text === 'string'
          ? payload.text.trim().toLowerCase().replace(/[^a-z]/g, '')
          : ''
      if (!text) return
      const before = room.state
      const after = applyGuess(before, text)
      // Same correctness criterion GameRoom.guess uses: a correct guess
      // advances the round (or ends the game); a wrong guess is a no-op.
      const correct = after.round !== before.round || after.phase !== before.phase
      const username = profiles.get(socket.id)?.username ?? ''
      broadcast(entry, 'game:guess', { username, text, correct })
      if (correct) room.guess(text) // drives turn:end / next turn / game:end
    })

    socket.on('game:giveup', () => {
      const entry = games.get(socket.id)
      if (!entry?.room || entry.room.aborted) return
      if (entry.room.paused) return // game-modes X4: frozen while paused
      const room = entry.room
      if (room.waitingForNext) return // round-end wait: ignore in-game relays
      if (room.state.phase !== 'playing') return
      if (entry.players[room.state.drawer] !== socket.id) return // drawer only
      if (room.timerSeconds !== null) return // unlimited games only
      room.giveUp() // reveals the word via turn:end (GameRoom handles it)
    })

    // ---- Async-play step 9: game:submit (doc 01 §4.1, §4.2 unlimited) ----
    // Early "send it" for ASYNC games ONLY (entry.code set + asyncRooms-marked
    // — D-1 fix: no room-null check; asyncRooms membership is the authoritative
    // async signal, see the game:guess gate comment). Sync games keep today's
    // behavior — game:submit returns early for them (unlimited giveup stays in
    // game:giveup).
    socket.on('game:submit', () => {
      const entry = games.get(socket.id)
      if (!entry) return
      // Async entries only: asyncRooms membership is the authoritative async
      // signal (D-1 fix — no room-null check; a converted game keeps its
      // aborted room). Live sync games never join the Set, so anything else
      // is ignored — sync behavior is untouched.
      if (entry.code == null || !asyncRooms.has(entry.code)) return
      const store = getStore()
      const record = store.get(entry.code)
      // Authorization: the async record must be a live, playing game, and the
      // sender must be the CURRENT drawer (record state.drawer vs. the games
      // entry's players).
      if (!record?.state || record.state.phase !== 'playing') return
      if (record.subPhase !== 'drawing') return // already sealed — idempotent no-op
      if (typeof record.endsAt === 'number' && Date.now() >= record.endsAt) return // expired; the sweeper AUTO-SEALS it (step 15e) — a late submit stays a no-op
      if (entry.players[record.state.drawer] !== socket.id) return // drawer only
      // Seal via asyncRound (idempotent: only the drawing phase seals; the
      // subPhase check above keeps a double submit a true no-op). D-4: the
      // sealed record WAITS in subPhase 'guessing' with endsAt null (state.
      // deadline null) until the guesser starts the guess timer
      // (game:startRound → startGuessTurn); the guess timer is the SAME
      // timerSeconds (rules.js scores a correct guess by remaining seconds);
      // unlimited: state.deadline stays null -> 0 points. No timers are
      // scheduled — guess-timer expiry = lose the round via the store
      // sweeper's auto-resolution (assumption 7a: no auto-advance).
      const next = submitTurn(record)
      store.set(entry.code, next) // persist the sealed record (bare code)
      // Tell the guesser (if online) that drawing is sealed — the SHARED
      // notifySealed helper (step 15e): word-free guesserView payload + the
      // just-sealed `:rec` recording as `segments` (drawing data, never the
      // word; cumulative per game — header block). The sweep auto-seal path
      // (drawing-phase expiry) emits the IDENTICAL payload through the same
      // helper — the client needs no change (D-4 flow).
      notifySealed(entry, entry.code, next)
    })

    // ---- Async-play step 16: game:startRound (D-4 — guesser starts the round) ----
    // The guesser's "start round" action (client button + wire built in 11b):
    // starts the guess timer for a sealed round. ASYNC games ONLY — same
    // relaxed gate as game:guess (entry.code set + asyncRooms-marked; D-1 fix:
    // no room-null check — converted games are the primary case). The sealed
    // record waits with endsAt null until this fires; startGuessTurn sets
    // endsAt = timerSeconds (null = unlimited) + guessStarted = true.
    // Pre-start guesses are rejected by guessTurn (room unchanged — persisted
    // harmlessly, NO resolution relay; v1 has no dedicated pre-start feedback
    // — the 11b UI enforces button-first; see the step-16 header block).
    socket.on('game:startRound', () => {
      const entry = games.get(socket.id)
      if (!entry) return
      // Async entries only: asyncRooms membership is the authoritative async
      // signal (D-1 fix — no room-null check; a converted game keeps its
      // aborted room). Live sync games never join the Set.
      if (entry.code == null || !asyncRooms.has(entry.code)) return
      const store = getStore()
      const record = store.get(entry.code) // BARE code key (':rec' = recordings)
      // Authorization: live playing record + the sender is the CURRENT
      // guesser (same pattern as the game:guess async branch).
      if (!record?.state || record.state.phase !== 'playing') return
      if (record.subPhase !== 'guessing') return // only a sealed, waiting round
      if (entry.players[record.state.guesser] !== socket.id) return // guesser only
      const next = startGuessTurn(record)
      store.set(entry.code, next) // persist under the bare code
      // Notify the GUESSER (minimal): guesserView carries endsAt +
      // guessStarted (they drive the 11b countdown/button); word-free (doc
      // 01 §4.5). The sender is verified to BE the guesser above, so this is
      // a direct emit (no sockets.get lookup needed). Step 18b: the drawer is
      // notified separately, just below.
      socket.emit('room:updated', guesserView(next))
      // Step 18b: notify the drawer that the guesser started the round
      const drawerSocketId = entry.players[record.state.drawer]
      const guesserUsername = profiles.get(socket.id)?.username ?? 'The other player'
      sockets.get(drawerSocketId)?.emit('room:updated', {
        drawerNotify: 'guessing',
        username: guesserUsername
      })
    })

    // ---- Round-flow (PLAN-round-flow step 2) ----
    // One idempotent vote per player per round-end wait; GameRoom starts the
    // next turn once both slots are set (or the auto-advance timer fires).
    socket.on('round:next', () => {
      const entry = games.get(socket.id)
      if (!entry?.room) return
      if (entry.room.paused) return // game-modes X4: frozen while paused
      const room = entry.room
      if (!room.waitingForNext) return
      const index = entry.players.indexOf(socket.id)
      if (index === -1) return
      room.markRoundReady(index) // idempotent — dedupes an already-set slot
    })

    // Home button: the leaver STAYS CONNECTED (assumption 7). Both games-map
    // entries are deleted FIRST so a concurrent/duplicate leave is a no-op;
    // then the room is aborted and pairing is cleaned for both sides. Only
    // the REMAINING player is told (`game:left`); the leaver gets no emit.
    socket.on('game:leave', () => {
      const entry = games.get(socket.id)
      if (!entry) return // no-op (e.g. after a natural game end)
      // Async-play step 8b: async games have no GameRoom (entry.room ===
      // null) — Home is a no-op for them until step 9-10 defines leave
      // semantics (keeps abort() off a null room).
      if (!entry.room) return
      for (const pid of entry.players) games.delete(pid)
      entry.room.abort()
      leavePairing(entry)
      for (const pid of entry.players) {
        if (pid !== socket.id) {
          sockets.get(pid)?.emit('game:left', { username: profiles.get(socket.id)?.username ?? '' })
        }
      }
    })

    socket.on('disconnect', () => {
      // Step 7a cleanup.
      prefs.remove(socket.id)
      limiters.delete(socket.id)
      snapshotSent.delete(socket.id) // async-play step 10: allow a reconnect snapshot
      const entry = games.get(socket.id)
      // Async-play step 8b: disconnect branch (doc 01 §4.3, §5.2-2/§5.2-3) —
      // async-marked game: do NOT abort/delete. Mark the player offline:
      // socket out of live presence (below), but profile, games entries and
      // the room record STAY; the round resumes via fetch-on-connect (step
      // 10) + the store sweeper.
      if (entry && entry.code != null && asyncRooms.has(entry.code)) {
        sockets.delete(socket.id)
        deviceIds.delete(socket.id)
        pairing.leave(socket.id)
        return
      }
      // game-modes step 5 (A6/X4): the old 9b sync→async CONVERSION is
      // REMOVED — a sync disconnect now PAUSES the game in place (A4 freeze)
      // instead. Only SYNC entries reach this branch: async-marked games
      // returned above, and async marking happens only in startGame's async
      // branch (entry.room === null there), so the asyncRooms guard is a
      // defensive net, not a live route.
      if (entry && entry.room && !asyncRooms.has(entry.code)) {
        // A3(b): a disconnect on an ALREADY-paused game means both players
        // are gone — destroy: abort the room, delete both games entries +
        // both profiles, pairing leave for both sides. No emit (nobody left).
        if (entry.paused) {
          for (const pid of entry.players) {
            profiles.delete(pid)
            sockets.delete(pid)
            deviceIds.delete(pid)
            games.delete(pid)
          }
          leavePairing(entry)
          entry.room.abort()
          return
        }
        // First disconnect: freeze in place (A4) — GameRoom.pause() sets the
        // paused flag and clears BOTH timers, emitting nothing; the handlers
        // emit room:paused here. No timers are scheduled (A3: no pause TTL —
        // a paused game is destroyed only by player action or restart).
        entry.room.pause()
        entry.paused = true
        // Async-play step 10 pattern: refresh device ids on the entry so the
        // identity-driven resume (step 6) can find this game by device (the
        // disconnecting player's deviceId is read before it is deleted below).
        // PROFILES ARE KEPT (X7: identity restore on rejoin).
        if (Array.isArray(entry.deviceIds)) {
          for (let i = 0; i < entry.players.length; i += 1) {
            const pid = entry.players[i]
            const dev = deviceIds.get(pid) ?? profiles.get(pid)?.deviceId ?? null
            if (dev) entry.deviceIds[i] = dev
          }
        }
        // Presence out for the dead socket. pairing.leave removes the dead
        // sid from the pairing room record (the other player still holds it,
        // so the record survives); leavePairing runs when both are gone.
        sockets.delete(socket.id)
        deviceIds.delete(socket.id)
        pairing.leave(socket.id)
        // X1: notify the REMAINING player — room:paused {code, username},
        // username = the DISCONNECTING player (profiles kept, so readable).
        const pausedUsername = profiles.get(socket.id)?.username ?? ''
        for (const pid of entry.players) {
          if (pid !== socket.id) {
            sockets.get(pid)?.emit('room:paused', {
              code: entry.code,
              username: pausedUsername,
            })
          }
        }
        return
      }
      // Step 7b cleanup (sync games — today's abort path, verbatim): profile
      // + socket registry, pairing leave, game abort.
      profiles.delete(socket.id)
      sockets.delete(socket.id)
      deviceIds.delete(socket.id) // async-play step 3
      pairing.leave(socket.id)
      games.delete(socket.id)
      if (entry) {
        entry.room.abort()
        for (const pid of entry.players) games.delete(pid)
      }
    })
  })

  // sweepResolve: async-play step 17 (D-3) — shared sweep-resolution seam
  // (truncate :rec + notify online clients); index.js feeds it the periodic
  // sweeper's resolved records via getStore's onSweep hook.
  return { prefs, limiters, deviceIds, sweepResolve } // deviceIds: async-play step 3 (tests/later steps)
}