/**
 * shared/game-core/state.js — pure-JS core state module (PLAN-react-port step 7).
 *
 * Holds:
 *  - the full closure-state inventory: ALL 13 per-initGame vars from
 *    public/js/game.js:75-92 (+ opponentUsername / pairedMode captured from
 *    `paired`), per doc 04 §1.1,
 *  - the gate enum (doc 04 §3.5) and its pure derivation,
 *  - every legacy `sync*` visibility function as a pure derivation
 *    (doc 04 §3.5:219-223),
 *  - the explicit `locallySealed` / `paused` flags (doc 04 §3.4 items 2/4),
 *  - A12 room fields: players/scores/winner marking + a per-turn token.
 *
 * Pure ESM: ZERO DOM/React/socket imports; importable under plain Node.
 */

/** Gate enum (doc 04 §3.5:209-215). */
export const GATE = Object.freeze({
  NONE: 'none',                          // sync game, or no async state yet
  DRAWING: 'drawing',                    // asyncPhase === 'drawing'
  SEALED_NOT_STARTED: 'sealed-not-started', // 'guessing' && !guessStarted && endsAt === null
  GUESSING: 'guessing',                  // 'guessing' && guessStarted (endsAt set)
  DONE: 'done',                          // asyncPhase === 'done'
});

/** All five gate values, frozen. */
export const GATE_VALUES = Object.freeze(Object.values(GATE));

/**
 * Fresh core state. Fields are the 13 closure vars (doc 04 §1.1) plus the
 * §3.4 hard-gate flags and the A12 room fields. Mutable plain object — the
 * reducer (step 8) derives new states from it; nothing here is frozen.
 *
 * NOTE on `countdown`: kept as an opaque slot for inventory parity
 * (doc 04 §1.1). The core NEVER owns a timer — countdown becomes DATA
 * (`deadline`, doc 04 §3.5) and the view ticks. Use deriveDeadline().
 */
export function createState(overrides = {}) {
  return {
    ...createBaseState(),
    ...overrides,
  };
}

function createBaseState() {
  return {
    // --- 13 closure vars (doc 04 §1.1 / game.js:75-92) ---------------------
    role: null,             // 'drawer' | 'guesser' | null
    drawing: false,         // local pointer is down (gates pointermove emit)
    lastPoint: null,        // last emitted point {x, y}; becomes `last` of next segment
    countdown: null,        // opaque handle slot — core never sets this (view-owned timer)
    turnEndsAt: null,       // sync deadline, ms epoch; null = unlimited
    turnStartedAt: null,    // client receive time — timer fraction denominator
    currentWord: null,      // drawer's word (screenshot hook via the `word` getter)
    asyncPhase: null,       // async subPhase 'drawing' | 'guessing' | 'done'; null = sync/no async yet
    guessStarted: false,    // D-4: guesser has started the guess timer
    asyncEndsAt: null,      // async deadline (snapshot `deadline` / room:updated `endsAt`)
    pendingReplaySegments: null, // sealed-but-not-started async recording: STASHED, not rendered
    opponentUsername: null, // captured from `paired` (async waiting note)
    pairedMode: null,       // 'sync' | 'async' from `paired`; also set 'async' by room:snapshot

    // --- §3.4 hard-gate flags ----------------------------------------------
    locallySealed: false,   // drawer submitted, awaiting guesser; cleared on next
                            // targeted turn:start / room:snapshot (§3.4 item 2)
    paused: false,          // explicit room:paused flag (§3.4 item 4)
    nextRoundVotePending: false, // optimistic round:next — "Waiting…" state (§3.4 item 3)

    // --- A12 room fields (doc 04 §2.1: score pairs + winner marking) -------
    players: [],            // [{ username, score }]
    winnerUsername: null,   // winner marking (chips / banner)
    turnToken: 0,           // bumped on every turn:start — per-turn chip reset (risk 3)

    // --- round/turn lifecycle (snapshot status, doc 04 §2.4) ---------------
    status: 'idle',         // 'idle' | 'in-round' | 'paused' | 'game-over'
    round: null,            // round number | null
    banner: null,           // null | { kind, text, winnerUsername }
  };
}

/**
 * Dual async signal — OR BOTH evidence sources, never collapse into one flag
 * (doc 04 §3.4 item 1 / risk 5): `pairedMode === 'async'` proves async at
 * match time; `asyncPhase !== null` proves async mid-game even when `paired`
 * said 'sync' (defensive race net for the removed conversion).
 */
export function isAsync(state) {
  return state.pairedMode === 'async' || state.asyncPhase !== null;
}

/**
 * Countdown as data instead of a timer (doc 04 §3.5, §2.4 `deadline`).
 * Pure view of the closure deadline vars; the view ticks against this.
 */
export function deriveDeadline(state) {
  return { endsAt: state.turnEndsAt, startedAt: state.turnStartedAt };
}

/**
 * Gate enum derivation (doc 04 §3.5:209-215) — pure function of
 * (asyncPhase, guessStarted, asyncEndsAt).
 */
export function deriveGate(state) {
  const { asyncPhase, guessStarted, asyncEndsAt } = state;
  if (asyncPhase === 'drawing') return GATE.DRAWING;
  if (asyncPhase === 'guessing') {
    if (!guessStarted && asyncEndsAt === null) return GATE.SEALED_NOT_STARTED;
    return GATE.GUESSING;
  }
  if (asyncPhase === 'done') return GATE.DONE;
  return GATE.NONE; // sync game, or no async state yet
}

/**
 * The five legacy `sync*` visibility derivations, exactly per
 * doc 04 §3.5:219-223 — pure function of (role, gate, paused, deadline).
 * `deadline.endsAt` is `state.turnEndsAt` (game.js:79, null = unlimited).
 *
 * The view re-derives these on EVERY snapshot and never latches optimistic
 * hides (doc 04 §3.4 item 3 / risk 4).
 */
export function deriveFlags(state) {
  const gate = deriveGate(state);
  const { role, paused } = state;
  const { endsAt } = deriveDeadline(state);
  return {
    gate,
    showStartRoundBtn: role === 'guesser' && gate === GATE.SEALED_NOT_STARTED,
    showSubmitBtn: role === 'drawer' && gate === GATE.DRAWING,
    guessInputEnabled: role !== 'drawer' && gate !== GATE.SEALED_NOT_STARTED && !paused,
    guessFormVisible: role !== 'drawer',
    showGiveup: role === 'drawer' && endsAt === null && !paused,
  };
}