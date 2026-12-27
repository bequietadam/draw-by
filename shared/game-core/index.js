/**
 * shared/game-core/index.js — the public core API (PLAN-react-port step 10;
 * doc 04 §2.3 ports + §2.4 API/snapshot, as finalized by A12).
 *
 * createGameCore(ports) assembles:
 *  - the single `handle(event, payload)` dispatcher (doc 04:24 §2.4 — the
 *    contract map stays in ONE place; mirrors net.on registration 1:1;
 *    per-event methods are NOT the primary surface — "NOT borrowed"),
 *  - `getState()` — a FROZEN plain-object snapshot (deep-frozen: every
 *    nested object/array too),
 *  - `subscribe(listener)` → unsubscribe; listener(snapshot) fires on
 *    every CHANGE (useSyncExternalStore-compatible, A9),
 *  - the 8 guarded actions from actions.js (step 9), wrapped so an action
 *    that MUTATED state also notifies subscribers.
 *
 * Ports (doc 04 §2.3:127-140):
 *   emit, feed, focusGuessInput, renderSegments, now — passed through to
 *   reduce.js (feed/focusGuessInput/renderSegments) and actions.js
 *   (emit/feed). `emit` defaults to a no-op so a missing port can never
 *   crash a guard-passing action; the other ports are optional-chained
 *   inside reduce.js/actions.js already.
 *
 * Snapshot shape (doc 04 §2.4 proposal + A12 finalization): the §2.4
 * fields PLUS players [{username, score}], winnerUsername, turnToken
 * (A12 — score pairs + winner marking + the per-turn chip-reset token),
 * plus the five derived flags (deriveFlags) so the view/adapter renders
 * buttons from the snapshot without re-implementing the derivation.
 *
 * State is MUTATED in place by reduce.js/actions.js (their convention);
 * this module owns the immutability boundary — every getState() returns a
 * fresh deep-frozen snapshot, so listeners can never observe a half-mutation.
 *
 * Pure ESM: imports only ./state.js, ./reduce.js, ./actions.js — zero
 * DOM/React/socket references; importable under plain Node (doc 04 §5.1).
 */

import { createState, deriveFlags, deriveDeadline } from './state.js';
import { applyEvent } from './reduce.js';
import { createActions } from './actions.js';

/**
 * Build a fresh deep-frozen snapshot of the mutable core state.
 */
function takeSnapshot(state) {
  const flags = deriveFlags(state);
  const snap = {
    // --- doc 04 §2.4 lifecycle + match fields ------------------------------
    status: state.status,
    mode: state.pairedMode,
    role: state.role,
    round: state.round,
    word: state.currentWord,
    opponentUsername: state.opponentUsername,
    async: state.asyncPhase === null
      ? null
      : {
          phase: state.asyncPhase,
          guessStarted: state.guessStarted,
          endsAt: state.asyncEndsAt,
        },
    gate: flags.gate,
    deadline: deriveDeadline(state), // { endsAt, startedAt } — countdown as data
    locallySealed: state.locallySealed,
    paused: state.paused,
    banner: state.banner
      ? { kind: state.banner.kind, text: state.banner.text, winnerUsername: state.banner.winnerUsername }
      : null,
    nextRoundVotePending: state.nextRoundVotePending,
    // --- A12 room fields (doc 04 §2.1 score pairs + winner marking) ---------
    players: state.players.map((pl) => ({ username: pl.username, score: pl.score })),
    winnerUsername: state.winnerUsername,
    turnToken: state.turnToken,
    // --- derived flags (doc 04 §3.5:219-223) — view renders from these -----
    showStartRoundBtn: flags.showStartRoundBtn,
    showSubmitBtn: flags.showSubmitBtn,
    guessInputEnabled: flags.guessInputEnabled,
    guessFormVisible: flags.guessFormVisible,
    showGiveup: flags.showGiveup,
  };
  return deepFreeze(snap);
}

/** Freeze a plain object/array recursively (snapshots are plain data only). */
function deepFreeze(obj) {
  if (obj && typeof obj === 'object') {
    for (const value of Object.values(obj)) deepFreeze(value);
    Object.freeze(obj);
  }
  return obj;
}

/**
 * Equality between two snapshots — the change detector for handle()/
 * actions. Snapshots rebuild nested objects (deadline/async/banner/players)
 * on every call, so identity comparison would always report a change;
 * the state is small plain JSON-safe data, so a JSON comparison is exact
 * and cheap.
 */
function snapshotChanged(before, after) {
  return JSON.stringify(before) !== JSON.stringify(after);
}

/**
 * Create the game core instance.
 *
 * @param {object} ports
 * @param {(name: string, payload?: object) => void} [ports.emit]
 *   socket emit — the core's ONLY outbound channel (doc 04 §2.3:131).
 * @param {(text: string) => void} [ports.feed]      feed line port.
 * @param {() => void} [ports.focusGuessInput]       guesser focus (risk 2).
 * @param {(segments: object[] | null, ctx?: {mode?: string}) => void} [ports.renderSegments]
 *   canvas seam: array = replay, null = clear (doc 04 §2.3:134-135);
 *   {mode:'incremental'} = draw without clearing (doc 05 §5 F1).
 * @param {() => number} [ports.now]                 () => epoch ms (default Date.now).
 * @returns {{
 *   handle: (event: string, payload?: object) => void,
 *   getState: () => object,
 *   subscribe: (listener: (snapshot: object) => void) => () => void,
 *   startRound: () => void,
 *   submitDrawing: () => void,
 *   sendGuess: (text: string) => void,
 *   giveUp: () => void,
 *   voteNextRound: () => void,
 *   beginStroke: (pt: object) => void,
 *   moveStroke: (pt: object) => void,
 *   endStroke: () => void,
 * }}
 */
export function createGameCore(ports = {}) {
  const { emit, feed, focusGuessInput, renderSegments, now } = ports;
  const safeEmit = typeof emit === 'function' ? emit : () => {};
  const timeNow = typeof now === 'function' ? now : Date.now;

  // The ONE mutable state object; every external read goes through
  // takeSnapshot()'s deep-frozen boundary.
  const state = createState();
  const listeners = new Set();

  function getState() {
    return takeSnapshot(state);
  }

  /**
   * subscribe(listener) → unsubscribe. listener(snapshot) fires on every
   * CHANGE (handle() and the state-mutating actions); a strict no-op call
   * (failed guard, unknown event) does NOT notify.
   */
  function subscribe(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('subscribe(listener): listener must be a function');
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function notify() {
    const snap = getState();
    // Copy first: a listener may unsubscribe mid-notify.
    for (const listener of [...listeners]) listener(snap);
  }

  /**
   * handle(event, payload) — the single inbound dispatcher (doc 04:184).
   * Unknown events are no-ops (reduce.js default case). The five non-game
   * events (game:left, room:created, timer:error, profile:error — owner
   * map main.js:7-28) are owned by App and never reach the core; `paired`
   * IS one of the 11 contract events.
   */
  function handle(event, payload) {
    const before = getState();
    applyEvent(state, event, payload, { feed, focusGuessInput, renderSegments }, timeNow());
    const after = getState();
    if (snapshotChanged(before, after)) notify();
  }

  // The 8 guarded actions (step 9). actions.js mutates state in place and
  // never notifies — wrap each so a mutating action also notifies.
  const actions = createActions({ getState: () => state, emit: safeEmit, feed });

  function wrapped(action) {
    return (...args) => {
      const before = getState();
      action(...args);
      const after = getState();
      if (snapshotChanged(before, after)) notify();
    };
  }

  return {
    handle,
    getState,
    subscribe,
    startRound: wrapped(actions.startRound),
    submitDrawing: wrapped(actions.submitDrawing),
    sendGuess: wrapped(actions.sendGuess),
    giveUp: wrapped(actions.giveUp),
    voteNextRound: wrapped(actions.voteNextRound),
    beginStroke: wrapped(actions.beginStroke),
    moveStroke: wrapped(actions.moveStroke),
    endStroke: wrapped(actions.endStroke),
  };
}