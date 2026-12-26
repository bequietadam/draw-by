// server/asyncRound.js — async round driver (PLAN Step 6; doc 01 §4.1, §4.2a, §5.2-5).
//
// Async rounds bypass GameRoom (PLAN Assumptions): this module drives the pure
// rules.js state directly with wall-clock deadlines.
//
// NO TIMERS: nothing in this file schedules a callback. Every deadline is a
// wall-clock `endsAt` epoch-ms value on the room record, resolved only by
// explicit actions (submit / guess) or by `sweepDeadlines` — called periodically
// by the store sweeper (wired in Step 7) and on access. There is NO auto-advance
// timer of any kind; rounds advance only via actions or deadline expiry.
//
// Room record contract (all other fields — code, players, recordings — are
// pass-through and owned by callers):
//   { state,        // rules.js game state (shape owned by rules.js)
//     subPhase,     // 'drawing' | 'guessing' | 'done'
//     endsAt,       // wall-clock deadline of the current sub-phase (epoch ms | null)
//     guessStarted } // boolean (D-4) — true once the guesser has started the
//                    // guess timer; distinguishes the waiting-for-guesser state
//                    // (guessing + endsAt null + false) from unlimited-mode
//                    // after start (guessing + endsAt null + true)
//
// Scoring is NEVER reimplemented: every resolution path delegates to rules.js
// (tick / giveUp / applyGuess -> endTurn), whose time-based formula
// max(0, ceil((deadline − now) / 1000)) reads state.deadline. To keep that
// formula authoritative, this module keeps `state.deadline` aligned with the
// current sub-phase `endsAt` (null in unlimited mode, so endTurn awards 0).
//
// WORD SECRECY (doc 01 §4.5): room records are server-side only — they carry
// state.word. Nothing returned for the guesser may include the word; build
// guesser-facing payloads from `guesserView(room)` (wordLength only). The word
// is revealed solely through rules.js's lastResult at turn resolution
// (timeout / correct guess / giveup) — the existing turn:end discipline.

import { RULES, tick, giveUp, applyGuess } from './rules.js';

// Internal: does this store record look like an async room (vs. e.g. the
// Step-5 recordings-only record, which has no state/subPhase)?
function isAsyncRoom(room) {
  return !!room && typeof room === 'object'
    && !!room.state && typeof room.state === 'object'
    && typeof room.subPhase === 'string';
}

// Internal: sync the room-level sub-phase after rules.js resolved/advanced the
// current turn. The next turn's drawing deadline is whatever rules.js set
// (null in unlimited mode — the drawer must submit; never a timer).
function afterTurnResolved(room, nextState) {
  if (nextState.phase !== 'playing') {
    return { ...room, state: nextState, subPhase: 'done', endsAt: null };
  }
  return { ...room, state: nextState, subPhase: 'drawing', endsAt: nextState.deadline };
}

/**
 * Begin an async turn: wall-clock drawing deadline from `now` (no timers).
 * Drawing window = the existing timerSeconds; null/unlimited = no deadline
 * (the drawer must submit). Rebases state.deadline to the same wall-clock
 * instant so rules.js scoring reads it. No-op copy when the game isn't playing
 * or a guessing window is already open.
 */
export function startAsyncTurn(room, now = Date.now()) {
  if (!room || !room.state || room.state.phase !== 'playing' || room.subPhase === 'guessing') {
    return { ...(room ?? {}) };
  }
  const state = room.state;
  const endsAt = state.timerSeconds === RULES.UNLIMITED ? null : now + state.timerSeconds * 1000;
  return {
    ...room,
    state: { ...state, deadline: endsAt },
    subPhase: 'drawing',
    endsAt
  };
}

/**
 * Early "send it" (D-4): the active drawer seals the recording; the turn moves
 * to the guessing phase and WAITS for the guesser — endsAt null, state.deadline
 * null, no timer running until the guesser calls startGuessTurn. Idempotent —
 * only the drawing phase can seal; a second submit is a no-op. guessStarted is
 * reset to false here so every round's wait state is distinguishable from
 * unlimited-mode-after-start.
 */
export function submitTurn(room, now = Date.now()) {
  if (!room || !room.state || room.state.phase !== 'playing' || room.subPhase !== 'drawing') {
    return { ...(room ?? {}) };
  }
  const state = room.state;
  return {
    ...room,
    state: { ...state, deadline: null },
    subPhase: 'guessing',
    endsAt: null,
    guessStarted: false
  };
}

/**
 * The guesser clicks "start round" (D-4, new client action wired in 11b): the
 * SAME timer (timerSeconds) now covers the guess. Sets the room-level started
 * marker and rebases state.deadline to the same instant — exactly like
 * startAsyncTurn, since rules.js scoring reads it. Unlimited mode = no guess
 * timer (endsAt null). No-op copy unless the record is a playing room waiting
 * in subPhase 'guessing' that hasn't started yet.
 */
export function startGuessTurn(room, now = Date.now()) {
  if (!room || !room.state || room.state.phase !== 'playing'
      || room.subPhase !== 'guessing' || room.guessStarted) {
    return { ...(room ?? {}) };
  }
  const state = room.state;
  const endsAt = state.timerSeconds === RULES.UNLIMITED ? null : now + state.timerSeconds * 1000;
  return {
    ...room,
    state: { ...state, deadline: endsAt },
    endsAt,
    guessStarted: true
  };
}

/**
 * Guesser's guess. Rejected while the round is still waiting for the guesser
 * to start (D-4). Once started, delegates entirely to rules.js applyGuess
 * (normalization, scoring via endTurn's ceil((deadline−now)/1000)); only
 * syncs the room-level sub-phase when the turn actually resolved, so records
 * never go stale between sweeps.
 */
export function guessTurn(room, text, now = Date.now()) {
  if (!room || !room.state || room.state.phase !== 'playing') return { ...(room ?? {}) };
  // D-4: guesses are rejected until the guesser has started the round timer
  // (room unchanged — handlers.js persists it harmlessly and relays nothing).
  if (room.subPhase === 'guessing' && !room.guessStarted) return { ...(room ?? {}) };
  const nextState = applyGuess(room.state, text, now);
  const resolved = nextState.round !== room.state.round
    || nextState.phase !== room.state.phase
    || nextState.lastResult !== room.state.lastResult;
  if (!resolved) return { ...room, state: nextState };
  return afterTurnResolved(room, nextState);
}

/**
 * Auto-resolve expired drawing/guessing phases. Called by the store
 * sweeper (Step 7) and on access. Non-async records, ended games, unexpired
 * turns, unlimited turns, and records waiting for the guesser (endsAt null,
 * D-4) are skipped — roomStore's idle TTL handles inactivity instead. Returns
 * [{code, room, sealed?}] for the records updated; each is persisted via
 * store.set (which also refreshes its idle TTL, keeping active async rooms
 * alive). `sealed: true` marks an AUTO-SEALED drawing-phase expiry (step 15e,
 * out-of-plan) — NOT a resolution: the caller's notify seam treats it like the
 * game:submit seal (handlers.js sweepResolve's sealed branch).
 *
 * Step 15e (out-of-plan, user-approved) BRANCH: a DRAWING-phase expiry
 * auto-seals via submitTurn — the exact game:submit transition (recording
 * sealed, subPhase 'guessing', endsAt/state.deadline null, guessStarted false;
 * the guess timer is armed only by the guesser's game:startRound). NO
 * timeout resolution, NO seat swap (rules.js tick/advance never runs here —
 * seat swaps belong to round RESOLUTION only).
 *
 * GUESSING-phase expiry resolution is UNCHANGED and reuses rules.js: timed
 * turns via tick(state, now) (endTurn with guesserCorrect:false, then
 * advance); unlimited-mode turns have state.deadline === null so tick is
 * inert — giveUp() ends the turn mode-agnostically. A resolved turn advances
 * to the next turn whose drawing deadline is rules.js's `deadline` (null in
 * unlimited = drawer must submit).
 */
export function sweepDeadlines(store, now = Date.now()) {
  if (!store || typeof store.keys !== 'function' || typeof store.get !== 'function') return [];
  const resolved = [];
  for (const code of store.keys()) {
    const room = store.get(code);
    if (!isAsyncRoom(room)) continue;
    if (room.state.phase !== 'playing') continue;
    if (typeof room.endsAt !== 'number' || now < room.endsAt) continue;
    // Step 15e (out-of-plan, user-approved): DRAWING-phase expiry AUTO-SEALS —
    // the same seal transition as the drawer's game:submit (submitTurn above):
    // the recording is sealed, the round moves to subPhase 'guessing' and WAITS
    // for the guesser (endsAt null, state.deadline null, guessStarted false —
    // the guess timer is armed only by the guesser's game:startRound, exactly
    // like the submit seal). NO timeout resolution and NO seat swap here:
    // rules.js tick/giveUp (which end the turn and swap roles) run only at
    // round RESOLUTION — the guessing-phase branch below is unchanged.
    if (room.subPhase === 'drawing') {
      const sealed = submitTurn(room, now);
      store.set(code, sealed);
      resolved.push({ code, room: sealed, sealed: true });
      continue;
    }
    const nextState = room.state.deadline === null ? giveUp(room.state) : tick(room.state, now);
    const nextRoom = afterTurnResolved(room, nextState);
    store.set(code, nextRoom);
    resolved.push({ code, room: nextRoom });
  }
  return resolved;
}

/**
 * Guesser-facing view: wordLength only — never the word (doc 01 §4.5).
 */
export function guesserView(room) {
  if (!room || !room.state) return null;
  return {
    round: room.state.round,
    wordLength: room.state.wordLength,
    score: [...room.state.score],
    endsAt: typeof room.endsAt === 'number' ? room.endsAt : null,
    guessStarted: room.guessStarted === true
  };
}